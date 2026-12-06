type Payload = Record<string, unknown>;

interface Content {
  title: string;
  body: string;
  link?: string;
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v : undefined;

const OUTCOME: Record<string, string> = {
  NO_ACTION: 'No further action was needed.',
  WARNING_ISSUED: 'The tutor has received a warning.',
  REFUND_ISSUED: 'A refund has been issued for this complaint.',
  TUTOR_SUSPENDED: 'The tutor has been suspended.',
};

function defaultsFor(type: string, role: string | undefined, p: Payload): Content | null {
  switch (type) {
    case 'COMPLAINT_STATUS_UPDATE':
      return {
        title: 'Complaint update',
        body: 'There is an update on your complaint.',
        link: p.kind === 'TUTOR_WARNING' ? '/tutor' : '/complaints',
      };
    case 'COMPLAINT_RESOLVED': {
      const dismissed = p.status === 'DISMISSED';
      const outcome = dismissed
        ? 'An admin reviewed your complaint and closed it without further action.'
        : `An admin resolved your complaint. ${OUTCOME[String(p.resolutionAction)] ?? ''}`.trim();
      const note = text(p.note);
      return {
        title: dismissed ? 'Your complaint was closed' : 'Your complaint was resolved',
        body: note ? `${outcome}\nAdmin note: ${note}` : outcome,
        link: '/complaints',
      };
    }
    case 'ADMIN_REVIEW_REQUIRED':
      return p.complaintId
        ? {
            title: 'New complaint to review',
            body: 'A new complaint was filed and needs an admin decision.',
            link: '/admin/disputes',
          }
        : null;
    case 'PAYMENT_RECEIVED':
      return {
        title: 'Payment update',
        body: 'There is an update on your payment.',
        link: '/payments/history',
      };
    case 'MATCH_FOUND':
      return {
        title: 'Tutor match found',
        body: 'A tutor has been approved for you. Complete payment to start your classes.',
        link: '/payments',
      };
    case 'MATCH_REJECTED':
      return {
        title: 'Tutor request not approved',
        body: 'Your tutor request could not be approved. Please choose another tutor.',
        link: role === 'PARENT' ? '/parent' : '/student/find-tutor',
      };
    case 'NEW_MESSAGE':
      return {
        title: 'New message',
        body: 'You have a new message in your class chat.',
        link: '/messaging',
      };
    case 'TUTOR_VERIFICATION_APPROVED':
      return {
        title: 'Your tutor profile is verified',
        body: 'You can now be matched with students.',
        link: '/tutor/profile',
      };
    case 'TUTOR_VERIFICATION_REJECTED':
      return {
        title: 'Tutor verification not approved',
        body: 'Please review your profile and documents, then submit again.',
        link: '/tutor/profile',
      };
    case 'FORMAT_SWITCH':
      return {
        title: 'Student changed class format',
        body: text(p.message) ?? 'A student changed their class format.',
        link: '/tutor/classes',
      };
    case 'GUARDIAN_INVITE':
    case 'GUARDIAN_INVITE_RESEND':
      return {
        title: 'Guardian invitation',
        body: 'You were invited to be a guardian on AKEW Tutor. Open your invitation to accept.',
      };
    default:
      return null;
  }
}

/** Adds a title, description and click-through link where the caller sent none. */
export function enrichNotificationPayload(type: string, payload: Payload, role?: string): Payload {
  const d = defaultsFor(type, role, payload);
  if (!d) return payload;
  return {
    ...payload,
    title: text(payload.title) ?? d.title,
    body: text(payload.body) ?? d.body,
    ...(text(payload.link) || !d.link ? {} : { link: d.link }),
  };
}
