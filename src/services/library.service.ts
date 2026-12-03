import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { evaluateTutorBadges } from './badgeEngine.js';
import {
  upload as storageUpload,
  getSignedUrl as storageGetSignedUrl,
  objectExists,
} from '../utils/providers/storage.client.js';

const LEGACY_FILE_URL_PREFIX = 'https://r2.akewtutor.com/';

function downloadName(title: string, fileUrl: string) {
  const key = fileUrl.startsWith(LEGACY_FILE_URL_PREFIX)
    ? fileUrl.slice(LEGACY_FILE_URL_PREFIX.length)
    : fileUrl;
  const ext = key.split('.').pop() ?? '';
  const base = title.replace(/[^A-Za-z0-9 _.-]/g, '_').trim() || 'download';
  return ext ? base + '.' + ext : base;
}

function toStorageKey(fileUrl: string) {
  return fileUrl.startsWith(LEGACY_FILE_URL_PREFIX)
    ? fileUrl.slice(LEGACY_FILE_URL_PREFIX.length)
    : fileUrl;
}

type DetectedMaterial = { fileType: 'PDF' | 'NOTE' | 'VIDEO'; contentType: string; ext: string };

function detectMaterialType(buf: Buffer): DetectedMaterial | null {
  const starts = (...bytes: number[]) =>
    buf.length >= bytes.length && bytes.every((b, i) => buf[i] === b);
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const isMov = buf.toString('latin1', 8, 12) === 'qt  ';
    return {
      fileType: 'VIDEO',
      contentType: isMov ? 'video/quicktime' : 'video/mp4',
      ext: isMov ? 'mov' : 'mp4',
    };
  }
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) {
    return { fileType: 'VIDEO', contentType: 'video/webm', ext: 'webm' };
  }
  if (starts(0x25, 0x50, 0x44, 0x46)) {
    return { fileType: 'PDF', contentType: 'application/pdf', ext: 'pdf' };
  }
  if (starts(0xff, 0xd8, 0xff)) {
    return { fileType: 'NOTE', contentType: 'image/jpeg', ext: 'jpg' };
  }
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return { fileType: 'NOTE', contentType: 'image/png', ext: 'png' };
  }
  if (
    buf.length >= 12 &&
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return { fileType: 'NOTE', contentType: 'image/webp', ext: 'webp' };
  }
  if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) {
    return { fileType: 'NOTE', contentType: 'application/msword', ext: 'doc' };
  }
  if (starts(0x50, 0x4b, 0x03, 0x04) && buf.includes('word/')) {
    return {
      fileType: 'NOTE',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: 'docx',
    };
  }
  return null;
}

export async function uploadMaterial(
  tutorId: string,
  cohortId: string,
  title: string,
  _fileType: string | undefined,
  fileBuffer: Buffer,
) {
  const cohort = await prisma.cohort.findUnique({ where: { id: cohortId } });
  if (!cohort || cohort.tutorId !== tutorId) {
    throw new ApiError(403, 'Not authorized to upload to this cohort');
  }

  // Type is derived from the file content, never from the client
  const detected = detectMaterialType(fileBuffer);
  if (!detected) {
    throw new ApiError(
      400,
      'Unsupported file type. Allowed: PDF, DOC, DOCX, JPG, PNG, WEBP, MP4, WEBM, MOV',
    );
  }

  if (detected.fileType !== 'VIDEO' && fileBuffer.length > 10 * 1024 * 1024) {
    throw new ApiError(413, 'File too large (max 10 MB, or 100 MB for video)');
  }

  const { storageKey } = await storageUpload(
    `library/${cohortId}/${Date.now()}.${detected.ext}`,
    fileBuffer,
    detected.contentType,
  );

  const material = await prisma.libraryMaterial.create({
    data: {
      cohortId,
      uploadedByTutorId: tutorId,
      title,
      fileType: detected.fileType as any,
      fileUrl: storageKey,
    },
  });
  await evaluateTutorBadges(tutorId);
  return material;
}
/**
 * callerId is the role's profile id (StudentProfile / TutorProfile / ParentProfile);
 * for ADMIN it is the user id and is unused. Admin has read access to any cohort.
 */
export async function listCohortMaterials(callerId: string, cohortId: string, role?: string) {
  if (role !== 'ADMIN') {
    let isMember = false;

    if (role === 'PARENT') {
      const links = await prisma.parentStudentRelationship.findMany({
        where: { parentId: callerId, status: 'ACTIVE' },
        select: { studentId: true },
      });
      const studentIds = links.map((l: { studentId: string }) => l.studentId);
      if (studentIds.length > 0) {
        const membership = await prisma.cohortMembership.findFirst({
          where: { cohortId, studentId: { in: studentIds }, status: 'ACTIVE' },
        });
        isMember = !!membership;
      }
    } else {
      const membership = await prisma.cohortMembership.findFirst({
        where: { cohortId, studentId: callerId, status: 'ACTIVE' },
      });
      isMember = !!membership;
    }

    if (!isMember) {
      const cohort = await prisma.cohort.findUnique({ where: { id: cohortId } });
      if (cohort?.tutorId !== callerId) {
        throw new ApiError(403, "Not authorized to view this cohort's materials");
      }
    }
  }

  const materials = await prisma.libraryMaterial.findMany({
    where: role === 'ADMIN' ? { cohortId } : { cohortId, removedAt: null },
    select: {
      id: true,
      title: true,
      fileType: true,
      fileUrl: true,
      createdAt: true,
      ...(role === 'ADMIN' ? { removedAt: true } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });
  const present: boolean[] =
    role === 'ADMIN'
      ? materials.map(() => true)
      : await Promise.all(
          materials.map((m) => (m.fileUrl ? objectExists(toStorageKey(m.fileUrl)) : true)),
        );
  const missingIds = materials.filter((_, i) => present[i] === false).map((m) => m.id);
  if (missingIds.length > 0) {
    await prisma.libraryMaterial.updateMany({
      where: { id: { in: missingIds } },
      data: { removedAt: new Date() },
    });
  }
  const liveMaterials = materials.filter((_, i) => present[i] !== false);
  // fileUrl holds the storage key (older rows hold the legacy r2.akewtutor.com URL);
  // hand back a short-lived signed download URL instead.
  return Promise.all(
    liveMaterials.map(async (m) => ({
      ...m,
      fileUrl: m.fileUrl ? await storageGetSignedUrl(toStorageKey(m.fileUrl), 3600) : m.fileUrl,
      downloadUrl: m.fileUrl
        ? await storageGetSignedUrl(toStorageKey(m.fileUrl), 3600, downloadName(m.title, m.fileUrl))
        : m.fileUrl,
    })),
  );
}

export async function adminManageLibrary(materialId: string, adminId: string, updates: any) {
  if (updates.remove) {
    return prisma.libraryMaterial.update({
      where: { id: materialId },
      data: { removedAt: new Date() },
    });
  }

  return prisma.libraryMaterial.update({
    where: { id: materialId },
    data: { title: updates.title },
  });
}

function consentKey(tutorId: string, studentId: string) {
  return tutorId + ':' + studentId;
}

export async function adminRecordingCompliance() {
  const sessions = await prisma.scheduledSession.findMany({
    where: {
      OR: [{ recordingStatus: { in: ['MISSING', 'ESCALATED'] } }, { status: 'COMPLETED' }],
    },
    include: {
      cohort: {
        select: {
          tutorId: true,
          tutor: { select: { user: { select: { name: true, email: true } } } },
          memberships: { where: { status: 'ACTIVE' }, select: { studentId: true } },
        },
      },
    },
    orderBy: { scheduledEnd: 'asc' },
  });

  const tutorIds = [
    ...new Set(sessions.map((s) => s.cohort?.tutorId).filter((id): id is string => !!id)),
  ];
  const studentIds = [
    ...new Set(sessions.flatMap((s) => (s.cohort?.memberships ?? []).map((m) => m.studentId))),
  ];
  const consents =
    studentIds.length > 0
      ? await prisma.recordingConsent.findMany({
          where: { tutorId: { in: tutorIds }, studentId: { in: studentIds } },
          select: {
            tutorId: true,
            studentId: true,
            tutorAcknowledgedAt: true,
            studentOrParentAcknowledgedAt: true,
          },
        })
      : [];
  const completeConsents = new Set(
    consents
      .filter((c) => c.tutorAcknowledgedAt && c.studentOrParentAcknowledgedAt)
      .map((c) => consentKey(c.tutorId, c.studentId)),
  );

  return sessions
    .map((row) => {
      const tutorId = row.cohort?.tutorId ?? null;
      const members = row.cohort?.memberships ?? [];
      const consentMissingCount = members.filter(
        (m) => !tutorId || !completeConsents.has(consentKey(tutorId, m.studentId)),
      ).length;
      return {
        sessionId: row.id,
        cohortId: row.cohortId,
        tutorId,
        tutorName: row.cohort?.tutor?.user?.name ?? null,
        tutorEmail: row.cohort?.tutor?.user?.email ?? null,
        scheduledEnd: row.scheduledEnd,
        recordingStatus: row.recordingStatus,
        consentIncomplete: consentMissingCount > 0,
        consentMissingCount,
      };
    })
    .filter(
      (r) =>
        r.recordingStatus === 'MISSING' || r.recordingStatus === 'ESCALATED' || r.consentIncomplete,
    );
}

export async function removeMaterial(tutorId: string, materialId: string) {
  const material = await prisma.libraryMaterial.findUnique({ where: { id: materialId } });
  if (!material || material.removedAt) throw new ApiError(404, 'Material not found');

  const cohort = await prisma.cohort.findUnique({ where: { id: material.cohortId } });
  if (!cohort || cohort.tutorId !== tutorId) {
    throw new ApiError(403, 'Not authorized to remove this material');
  }

  await prisma.libraryMaterial.update({
    where: { id: materialId },
    data: { removedAt: new Date() },
  });
  return { id: materialId, removed: true };
}

export async function adminLibraryActivity(q?: string) {
  const term = (q ?? '').trim();
  const userMatch = {
    OR: [
      { email: { contains: term, mode: 'insensitive' as const } },
      { phone: { contains: term } },
      { name: { contains: term, mode: 'insensitive' as const } },
    ],
  };
  const where = term
    ? {
        OR: [
          { cohort: { tutor: { user: userMatch } } },
          { cohort: { memberships: { some: { student: { user: userMatch } } } } },
        ],
      }
    : {};
  const userSelect = { select: { name: true, email: true, phone: true } };

  const rows = await prisma.libraryMaterial.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: {
      id: true,
      title: true,
      fileType: true,
      fileUrl: true,
      createdAt: true,
      removedAt: true,
      cohortId: true,
      cohort: {
        select: {
          tutor: { select: { user: userSelect } },
          memberships: { select: { student: { select: { user: userSelect } } }, take: 10 },
        },
      },
    },
  });

  const lastEvent = (r: { createdAt: Date; removedAt: Date | null }) =>
    (r.removedAt ?? r.createdAt).getTime();
  const sorted = [...rows].sort((a, b) => lastEvent(b) - lastEvent(a)).slice(0, 100);

  return Promise.all(
    sorted.map(async (r) => ({
      id: r.id,
      title: r.title,
      fileType: r.fileType,
      cohortId: r.cohortId,
      createdAt: r.createdAt,
      removedAt: r.removedAt,
      fileUrl: r.fileUrl ? await storageGetSignedUrl(toStorageKey(r.fileUrl), 3600) : null,
      tutor: r.cohort?.tutor?.user ?? null,
      students: (r.cohort?.memberships ?? []).map((m) => m.student.user),
    })),
  );
}
