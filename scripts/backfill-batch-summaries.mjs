import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { initializeApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  query,
  where,
  getDocs,
  writeBatch,
  doc
} from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const BATCH_SUMMARY_VERSION = 1;
const NO_APLICA_DISTRICT_NAME = 'NO APLICA';
const NUMERIC_CEDULA_PATTERN = /^(?:[VEJGP]-?)?\d[\d.\-\s]*$/i;
const MAX_IN_CLAUSE = 30;
const WRITE_BATCH_CHUNK_SIZE = 450;

function isGenericIdentity(id) {
  if (!id) return true;
  const clean = String(id).trim().toUpperCase();
  return (
    clean === '' ||
    clean === 'S/C' ||
    clean === 'N/A' ||
    clean === 'NO_DISPONIBLE' ||
    clean === 'SIN CEDULA' ||
    clean === 'NONE'
  );
}

function normalizeCedula(raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (isGenericIdentity(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (NUMERIC_CEDULA_PATTERN.test(trimmed)) {
    return trimmed.replace(/\D/g, '');
  }
  return trimmed.toUpperCase();
}

function filterUniqueDraftMembers(withoutCode, excludedIdentities) {
  const seenDraftIdentities = new Set();
  const drafts = [];

  for (const m of withoutCode) {
    if (isGenericIdentity(m.identity)) {
      drafts.push(m);
      continue;
    }
    const normalizedId = normalizeCedula(m.identity);
    if (!excludedIdentities.has(normalizedId) && !seenDraftIdentities.has(normalizedId)) {
      seenDraftIdentities.add(normalizedId);
      drafts.push(m);
    }
  }

  return drafts;
}

/**
 * Mirrors `deduplicateBatchMembers` in `src/features/batches/api/membersCrud.ts`.
 */
export function deduplicateBatchMembersForBackfill(batchMembers) {
  const withCode = batchMembers.filter((m) => Boolean(m.recognition_code?.trim()));
  const withoutCode = batchMembers.filter((m) => !m.recognition_code?.trim());

  if (withCode.length === 0) {
    const deduped = filterUniqueDraftMembers(withoutCode, new Set());
    return {
      members: deduped,
      dedupedDuplicates: batchMembers.length - deduped.length
    };
  }

  const seenCodedIdentities = new Set();
  const finalized = [];
  const finalizedIdentities = new Set();

  for (const m of withCode) {
    if (isGenericIdentity(m.identity)) {
      finalized.push(m);
      continue;
    }
    const normalizedId = normalizeCedula(m.identity);
    if (!seenCodedIdentities.has(normalizedId)) {
      seenCodedIdentities.add(normalizedId);
      finalized.push(m);
    }
    finalizedIdentities.add(normalizedId);
  }

  const remainingDrafts = filterUniqueDraftMembers(withoutCode, finalizedIdentities);
  const deduped = [...finalized, ...remainingDrafts];
  return {
    members: deduped,
    dedupedDuplicates: batchMembers.length - deduped.length
  };
}

function isNoAplicaDistrict(district) {
  return district?.name?.trim().toUpperCase() === NO_APLICA_DISTRICT_NAME;
}

function resolveFiniteId(memberVal, batchVal) {
  if (memberVal !== undefined && memberVal !== null && Number.isFinite(memberVal) && memberVal >= 0) {
    return memberVal;
  }
  if (
    (memberVal === undefined || memberVal === null || Number.isNaN(memberVal)) &&
    batchVal !== undefined &&
    batchVal !== null &&
    Number.isFinite(batchVal) &&
    batchVal >= 0
  ) {
    return batchVal;
  }
  return 0;
}

function resolveMemberHierarchyForBackfill(member, batch, hierarchy = {}) {
  if (member.unit === 'no_scout') {
    return {
      regionId: 0,
      districtId: 0,
      groupId: 0,
      isNationalInstitutional: false
    };
  }

  const districts = hierarchy.districts ?? [];
  const groups = hierarchy.groups ?? [];
  const groupId = resolveFiniteId(member.group_id, batch?.group_id);

  if (groupId > 0) {
    const matchedGroup = groups.find((g) => g.id === groupId);
    if (matchedGroup) {
      const rawDistrictId =
        Number.isFinite(matchedGroup.district_id) && matchedGroup.district_id > 0
          ? matchedGroup.district_id
          : 0;
      const matchedDistrict =
        rawDistrictId > 0 ? districts.find((d) => d.id === rawDistrictId) : undefined;
      const districtId =
        rawDistrictId > 0 && !isNoAplicaDistrict(matchedDistrict) ? rawDistrictId : 0;
      const hasValidDistrictRegion =
        matchedDistrict !== undefined &&
        Number.isFinite(matchedDistrict.region_id) &&
        matchedDistrict.region_id > 0;
      const regionId = hasValidDistrictRegion
        ? matchedDistrict.region_id
        : resolveFiniteId(member.region_id, batch?.region_id);

      return {
        regionId,
        districtId,
        groupId,
        isNationalInstitutional: false
      };
    }
  }

  const rawDistrictId = resolveFiniteId(member.district_id, batch?.district_id);
  const matchedDistrict =
    rawDistrictId > 0 ? districts.find((d) => d.id === rawDistrictId) : undefined;
  const isNoAplicaDist = rawDistrictId > 0 && isNoAplicaDistrict(matchedDistrict);
  const districtId = isNoAplicaDist ? 0 : rawDistrictId;

  let regionId = 0;
  if (districtId > 0 && matchedDistrict && matchedDistrict.region_id > 0) {
    regionId = matchedDistrict.region_id;
  } else {
    const directRegionId = resolveFiniteId(member.region_id, batch?.region_id);
    if (directRegionId > 0) {
      regionId = directRegionId;
    } else if (isNoAplicaDist && matchedDistrict && matchedDistrict.region_id > 0) {
      regionId = matchedDistrict.region_id;
    }
  }

  const isNationalInstitutional =
    member.unit === 'institucional' && regionId === 0 && districtId === 0 && groupId === 0;

  return {
    regionId,
    districtId,
    groupId,
    isNationalInstitutional
  };
}

function finalizeKeysFromCountMap(idCountMap, extraKeys = []) {
  const sortedIds = Array.from(idCountMap.entries())
    .sort((a, b) => {
      const countDiff = b[1] - a[1];
      if (countDiff !== 0) return countDiff;
      return a[0] - b[0];
    })
    .map(([id]) => `id:${id}`);

  const combined = [...sortedIds, ...extraKeys];
  return combined.length > 0 ? combined : ['0'];
}

/**
 * Pure summary helper mirroring `deriveBatchSummary` in
 * `src/features/batches/utils/batchTerritorial.ts` (including legacy duplicate dedup).
 */
export function computeBackfillBatchSummary(rawBatchMembers, batch, hierarchy = {}) {
  const { members, dedupedDuplicates } = deduplicateBatchMembersForBackfill(rawBatchMembers ?? []);
  const memberCount = members.length;
  const pendingCount = members.filter((m) => m.status === 'pending').length;
  const eligibleCount = members.filter(
    (m) => m.status === 'active' || m.status === 'exceptional'
  ).length;

  if (memberCount === 0) {
    return {
      summary: {
        version: BATCH_SUMMARY_VERSION,
        member_count: 0,
        pending_count: 0,
        eligible_count: 0,
        region_keys: ['0'],
        district_keys: ['0'],
        group_keys: ['0']
      },
      dedupedDuplicates
    };
  }

  const allNoScout = members.every((m) => m.unit === 'no_scout');
  if (allNoScout) {
    return {
      summary: {
        version: BATCH_SUMMARY_VERSION,
        member_count: memberCount,
        pending_count: pendingCount,
        eligible_count: eligibleCount,
        region_keys: ['0'],
        district_keys: ['0'],
        group_keys: ['no_scout']
      },
      dedupedDuplicates
    };
  }

  const effectiveMembers = members.filter((m) => m.unit !== 'no_scout');
  const regionCounts = new Map();
  const districtCounts = new Map();
  const groupCounts = new Map();
  let nationalCount = 0;

  for (const member of effectiveMembers) {
    const resolved = resolveMemberHierarchyForBackfill(member, batch, hierarchy);

    if (resolved.isNationalInstitutional) {
      nationalCount += 1;
      continue;
    }

    if (resolved.regionId > 0) {
      regionCounts.set(resolved.regionId, (regionCounts.get(resolved.regionId) ?? 0) + 1);
    }
    if (resolved.districtId > 0) {
      districtCounts.set(resolved.districtId, (districtCounts.get(resolved.districtId) ?? 0) + 1);
    }
    if (resolved.groupId > 0) {
      groupCounts.set(resolved.groupId, (groupCounts.get(resolved.groupId) ?? 0) + 1);
    }
  }

  return {
    summary: {
      version: BATCH_SUMMARY_VERSION,
      member_count: memberCount,
      pending_count: pendingCount,
      eligible_count: eligibleCount,
      region_keys: finalizeKeysFromCountMap(regionCounts, nationalCount > 0 ? ['nacional'] : []),
      district_keys: finalizeKeysFromCountMap(districtCounts),
      group_keys: finalizeKeysFromCountMap(groupCounts)
    },
    dedupedDuplicates
  };
}

export function parseBackfillCliArgs(argv) {
  let apply = false;
  let force = false;
  let allUsers = false;
  let uid = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      apply = false;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--all-users') {
      allUsers = true;
    } else if (arg === '--uid') {
      uid = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--uid=')) {
      uid = arg.slice('--uid='.length);
    }
  }

  if (!uid && !allUsers) {
    throw new Error(
      'Missing required scope flag: pass --uid <uid> (recommended for Spark quotas) or explicit --all-users.'
    );
  }

  return { apply, force, allUsers, uid };
}

function getFirebaseConfig() {
  return {
    apiKey: process.env.VITE_FIREBASE_API_KEY || 'AIzaSyCRhmtHPH-W7X1bvWKencfxv7-gOLB5XUE',
    authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || 'chil-2d600.firebaseapp.com',
    projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'chil-2d600',
    storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || 'chil-2d600.firebasestorage.app',
    messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '941642326953',
    appId: process.env.VITE_FIREBASE_APP_ID || '1:941642326953:web:3334d5987cb9579d0edab8',
    measurementId: process.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-FZ56YEC843'
  };
}

async function main() {
  const { apply, force, allUsers, uid } = parseBackfillCliArgs(process.argv.slice(2));
  const firebaseConfig = getFirebaseConfig();
  const app = initializeApp(firebaseConfig);
  const db = getFirestore(app);

  const hierarchyPath = join(__dirname, '../src/data/hierarchy.json');
  const hierarchyData = JSON.parse(readFileSync(hierarchyPath, 'utf8'));

  const batchesQuery = allUsers
    ? collection(db, 'batches')
    : query(collection(db, 'batches'), where('user_id', '==', uid));

  const batchesSnapshot = await getDocs(batchesQuery);
  const allBatches = batchesSnapshot.docs.map((d) => ({
    docId: d.id,
    data: d.data()
  }));

  const scanned = allBatches.length;
  const targets = allBatches.filter(({ data }) => {
    if (force) return true;
    return data?.summary?.version !== BATCH_SUMMARY_VERSION;
  });
  const skipped = scanned - targets.length;
  const missing = targets.length;

  let estimatedReads = Math.max(1, batchesSnapshot.size);
  let dedupedDuplicates = 0;
  const membersByBatchId = new Map();

  for (let i = 0; i < targets.length; i += MAX_IN_CLAUSE) {
    const chunkBatches = targets.slice(i, i + MAX_IN_CLAUSE);
    const chunkIds = chunkBatches
      .map((entry) => Number(entry.data?.id ?? entry.docId))
      .filter((id) => Number.isFinite(id));

    if (chunkIds.length === 0) continue;

    const membersQuery = query(
      collection(db, 'scout_members'),
      where('batch_id', 'in', chunkIds)
    );
    const membersSnap = await getDocs(membersQuery);
    estimatedReads += Math.max(1, membersSnap.size);

    for (const memberDoc of membersSnap.docs) {
      const member = memberDoc.data();
      const numericBatchId = Number(member.batch_id);
      if (!Number.isFinite(numericBatchId)) continue;
      const bucket = membersByBatchId.get(numericBatchId) ?? [];
      bucket.push(member);
      membersByBatchId.set(numericBatchId, bucket);
    }
  }

  const nowIso = new Date().toISOString();
  const updates = targets.map(({ docId, data }) => {
    const numericBatchId = Number(data?.id ?? docId);
    const rawMembers = membersByBatchId.get(numericBatchId) ?? [];
    const computed = computeBackfillBatchSummary(rawMembers, data, hierarchyData);
    dedupedDuplicates += computed.dedupedDuplicates;
    return {
      docId,
      batchId: numericBatchId,
      summary: computed.summary,
      updatedAt: nowIso
    };
  });

  const estimatedWrites = updates.length;
  let updated = 0;
  const failedBatchIds = [];

  if (apply && updates.length > 0) {
    for (let i = 0; i < updates.length; i += WRITE_BATCH_CHUNK_SIZE) {
      const chunk = updates.slice(i, i + WRITE_BATCH_CHUNK_SIZE);
      const batchOp = writeBatch(db);
      for (const item of chunk) {
        batchOp.update(doc(db, 'batches', String(item.docId)), {
          summary: item.summary,
          updated_at: item.updatedAt
        });
      }
      try {
        await batchOp.commit();
        updated += chunk.length;
      } catch (err) {
        console.error(`Failed to commit chunk starting at index ${i}:`, err);
        failedBatchIds.push(...chunk.map((item) => item.batchId));
      }
    }
  }

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    scope: allUsers ? 'all-users' : `uid:${uid}`,
    force,
    scanned,
    skipped,
    missing,
    updated,
    dedupedDuplicates,
    estimatedReads,
    estimatedWrites,
    failedBatchIds
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(failedBatchIds.length > 0 ? 1 : 0);
}

const isDirectCliExecution =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectCliExecution) {
  main().catch((err) => {
    console.error('Backfill failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
