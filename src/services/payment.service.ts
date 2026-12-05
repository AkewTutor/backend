import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { initiateCheckout, verifyWebhookSignature } from '../utils/providers/chapa.client.js';
import { applyToPayment } from './promotion.service.js';
import { isRenewalDue, renewalPeriodStart } from './paymentDue.service.js';
import { generateSessionsForCohort } from './session.service.js';
import { resumeOnPayment } from './paymentPause.service.js';
import logger from '../utils/logger.js';
import { env } from '../config/env.js';
import { Prisma } from '@prisma/client';
import { BILLING_CYCLE_WEEKS, captureCohortSchedule } from './cohortSchedule.service.js';

const BILLING_PERIOD_DAYS = BILLING_CYCLE_WEEKS * 7;

async function getPaymentQuote(
  callerId: string,
  callerRole: string,
  cohortMembershipId: string,
  promotionCode?: string,
) {
  const membership = await prisma.cohortMembership.findUnique({
    where: { id: cohortMembershipId },
    include: { cohort: true, student: true },
  });

  if (!membership) throw new ApiError(404, 'CohortMembership not found');
  if (callerRole === 'PARENT') {
    const parentProfile = await prisma.parentProfile.findUnique({ where: { userId: callerId } });
    if (!parentProfile) throw new ApiError(403, 'Insufficient permissions to pay for this student');
    const rel = await prisma.parentStudentRelationship.findFirst({
      where: { parentId: parentProfile.id, studentId: membership.studentId, status: 'ACTIVE' },
    });
    if (!rel) throw new ApiError(403, 'Insufficient permissions to pay for this student');
  } else if (callerRole !== 'STUDENT' || callerId !== membership.student.userId) {
    throw new ApiError(403, 'Insufficient permissions to pay for this student');
  }
  const { cohort } = membership;
  const renewalDue =
    membership.status === 'ACTIVE' &&
    cohort.status === 'ACTIVE' &&
    (await isRenewalDue(membership.id));
  if (
    (membership.status !== 'PENDING_PAYMENT' && !renewalDue) ||
    (cohort.status !== 'PENDING_PAYMENT' && cohort.status !== 'ACTIVE')
  ) {
    throw new ApiError(409, 'This membership is not awaiting payment');
  }

  const pricing = await prisma.pricingConfig.findFirst({
    where: { format: cohort.format, isActive: true },
  });

  if (!pricing) throw new ApiError(500, 'Pricing configuration missing');

  // Bookings created before schedule capture may still need a frozen cadence.
  const schedule =
    cohort.sessionsPerWeek === null ||
    (cohort.status === 'PENDING_PAYMENT' && cohort.schedule === null)
      ? await captureCohortSchedule(cohort.tutorId, cohort.sessionsPerWeek)
      : null;
  const sessionsPerWeek = schedule?.sessionsPerWeek ?? cohort.sessionsPerWeek;
  if (sessionsPerWeek === null || sessionsPerWeek <= 0) {
    throw new ApiError(409, 'This class needs enough recurring availability before payment');
  }

  const sessionsBilled = sessionsPerWeek * BILLING_CYCLE_WEEKS;
  const hourlyRate = pricing.pricePerStudentPerHour.toString();
  const originalAmount = new Prisma.Decimal(hourlyRate)
    .times(sessionsBilled)
    .toFixed(2, Prisma.Decimal.ROUND_HALF_UP);
  const amount = promotionCode
    ? (await applyToPayment(promotionCode, originalAmount)).discountedAmount
    : originalAmount;
  return {
    cohort,
    schedule,
    renewal: renewalDue,
    quote: {
      hourlyRate,
      sessionsBilled,
      originalAmount,
      discountAmount: new Prisma.Decimal(originalAmount).minus(amount).toFixed(2),
      amount,
      billingPeriodDays: BILLING_PERIOD_DAYS,
    },
  };
}

export async function previewPayment(
  callerId: string,
  callerRole: string,
  cohortMembershipId: string,
  promotionCode?: string,
) {
  const { quote } = await getPaymentQuote(callerId, callerRole, cohortMembershipId, promotionCode);
  return quote;
}

export async function initiatePayment(
  callerId: string,
  callerRole: string,
  cohortMembershipId: string,
  promotionCode?: string,
) {
  const { cohort, schedule, quote, renewal } = await getPaymentQuote(
    callerId,
    callerRole,
    cohortMembershipId,
    promotionCode,
  );
  if (schedule) {
    const { count } = await prisma.cohort.updateMany({
      where: {
        id: cohort.id,
        sessionsPerWeek: cohort.sessionsPerWeek,
        schedule: { equals: Prisma.AnyNull },
        status: cohort.status,
      },
      data: schedule,
    });
    if (count === 0) {
      const refreshed = await getPaymentQuote(
        callerId,
        callerRole,
        cohortMembershipId,
        promotionCode,
      );
      if (refreshed.schedule || refreshed.quote.amount !== quote.amount) {
        throw new ApiError(
          409,
          'The class schedule changed. Check the payment total and try again',
        );
      }
    }
  }
  const { amount, billingPeriodDays } = quote;
  const billingPeriodStart = renewal ? await renewalPeriodStart(cohortMembershipId) : new Date();
  const payment = await prisma.payment.create({
    data: {
      cohortMembershipId,
      amount: new Prisma.Decimal(amount),
      status: 'PENDING',
      billingPeriodStart,
      billingPeriodEnd: new Date(
        billingPeriodStart.getTime() + billingPeriodDays * 24 * 60 * 60 * 1000,
      ),
    },
  });

  let checkoutUrl: string;
  try {
    ({ checkoutUrl } = await initiateCheckout(
      amount,
      payment.id,
      `${env.PUBLIC_API_URL}/payments/webhook/chapa`,
    ));
  } catch {
    // Provider rejected or was unreachable; the PENDING row stays so a retry can reuse it.
    throw new ApiError(502, 'Payment provider is unavailable. Please try again later.');
  }

  return {
    paymentId: payment.id,
    chapaCheckoutUrl: checkoutUrl,
    amount,
    status: 'PENDING',
  };
}

export async function handleChapaWebhook(rawBody: Buffer, signatureHeader: string) {
  const isValid = await verifyWebhookSignature(rawBody, signatureHeader);
  if (!isValid) {
    throw new ApiError(400, 'Invalid webhook signature');
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf-8'));
  } catch (err) {
    throw new ApiError(400, 'Invalid JSON body');
  }

  const { event, tx_ref } = payload;
  const payment = await prisma.payment.findUnique({
    where: { id: tx_ref },
    include: { cohortMembership: true },
  });

  if (!payment) return { received: true }; // Ignore unknown

  if (payment.status === 'SUCCESS' || payment.status === 'FAILED') {
    return { received: true };
  }

  if (event === 'SUCCESS' || event === 'charge.success') {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'SUCCESS' },
    });

    // First payment activates the membership and its cohort. Other statuses
    // (e.g. a paused membership paying late) are deliberately left untouched.
    if (payment.cohortMembership.status === 'PENDING_PAYMENT') {
      await prisma.cohortMembership.update({
        where: { id: payment.cohortMembership.id },
        data: { status: 'ACTIVE' },
      });
      await prisma.cohort.updateMany({
        where: { id: payment.cohortMembership.cohortId, status: 'PENDING_PAYMENT' },
        data: { status: 'ACTIVE' },
      });
    }

    if (!payment.cohortMembership.billingCycleAnchorDate) {
      await prisma.cohortMembership.update({
        where: { id: payment.cohortMembership.id },
        data: { billingCycleAnchorDate: new Date() },
      });
      await generateSessionsForCohort(payment.cohortMembership.cohortId);
    }

    try {
      await resumeOnPayment(payment.cohortMembership.id);
    } catch (error) {
      logger.error(error, 'Resuming paused membership after payment failed');
    }
  } else {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED' },
    });
  }

  return { received: true };
}

export async function getPaymentHistory(
  callerId: string,
  callerRole: string,
  studentId?: string,
  page = 1,
  limit = 20,
) {
  let targetStudentProfileId = studentId;
  if (callerRole === 'STUDENT') {
    const studentProfile = await prisma.studentProfile.findUnique({ where: { userId: callerId } });
    if (!studentProfile) throw new ApiError(403, 'Student profile not found');
    targetStudentProfileId = studentProfile.id;
  }

  if (!targetStudentProfileId) throw new ApiError(400, 'studentId is required for parents');

  if (callerRole === 'PARENT') {
    const parentProfile = await prisma.parentProfile.findUnique({ where: { userId: callerId } });
    if (!parentProfile) throw new ApiError(403, 'Parent profile not found');
    const rel = await prisma.parentStudentRelationship.findFirst({
      where: { parentId: parentProfile.id, studentId: targetStudentProfileId, status: 'ACTIVE' },
    });
    if (!rel) throw new ApiError(403, 'Insufficient permissions');
  }

  const skip = (page - 1) * limit;
  const [payments, total] = await Promise.all([
    prisma.payment.findMany({
      where: { cohortMembership: { studentId: targetStudentProfileId } },
      skip,
      take: Number(limit),
      orderBy: { createdAt: 'desc' },
    }),
    prisma.payment.count({
      where: { cohortMembership: { studentId: targetStudentProfileId } },
    }),
  ]);

  return {
    payments,
    page: Number(page),
    limit: Number(limit),
    total,
  };
}
