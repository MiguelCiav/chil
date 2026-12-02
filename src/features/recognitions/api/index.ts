import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  deleteDoc,
  deleteField,
  writeBatch,
  query,
  where
} from 'firebase/firestore';
import { db, auth } from '../../../lib/firebase';
import { createKeyedSessionCache } from '../../../lib/sessionCache';
import {
  deletePersistentEntries,
  deletePersistentEntry,
  getPersistentEntry,
  LONG_CACHE_TTL_MS,
  setPersistentEntry
} from '../../../lib/persistentCache';
import {
  RecognitionType,
  CreateRecognitionTypeParams,
  UpdateRecognitionTypeParams,
  CertificateTemplate
} from '../types';

export const MAX_FIRESTORE_TEMPLATE_BYTES = 950_000;

interface CachedTemplateEntry {
  template: CertificateTemplate | null;
  templateVersion?: string;
}

const recognitionTypesByUserCache = createKeyedSessionCache<string, RecognitionType[]>();
const coldRecognitionTypeByIdCache = createKeyedSessionCache<string, RecognitionType | null>();
const recognitionTemplatesByIdCache = createKeyedSessionCache<string, CachedTemplateEntry>();

interface PersistedTemplateWrapper {
  template: CertificateTemplate | null;
  templateVersion?: string;
}

interface PersistedColdRecordWrapper {
  record: RecognitionType | null;
}

function getCatalogPersistentKey(uid: string): string {
  return `recognition_types:${uid}`;
}

function getColdRecordPersistentKey(uid: string, id: string): string {
  return `recognition_type:${uid}:${id}`;
}

function getTemplatePersistentKey(uid: string, id: string): string {
  return `recognition_template:${uid}:${id}`;
}

function isTemplateVersionFresh(cachedVersion?: string, expectedVersion?: string): boolean {
  if (!expectedVersion) {
    return true;
  }
  return cachedVersion === expectedVersion;
}

function stripTemplateForCatalog(item: RecognitionType): RecognitionType {
  return {
    id: item.id,
    name: item.name,
    created_at: item.created_at,
    ...(item.user_id ? { user_id: item.user_id } : {}),
    ...(item.template_updated_at ? { template_updated_at: item.template_updated_at } : {})
  };
}

function sortRecognitionTypes(items: RecognitionType[]): RecognitionType[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
}

function findCachedRecognitionCatalogById(id: string): RecognitionType | null {
  for (const list of recognitionTypesByUserCache.values()) {
    const found = list.find((item) => item.id === id);
    if (found) {
      return found;
    }
  }
  return null;
}

async function persistCatalogSnapshot(
  uid: string,
  items: RecognitionType[],
  notifyTabs = true
): Promise<void> {
  if (!uid) return;
  await setPersistentEntry(
    getCatalogPersistentKey(uid),
    uid,
    items.map(stripTemplateForCatalog),
    undefined,
    notifyTabs
  );
}

async function upsertRecognitionTypeInCache(
  item: RecognitionType,
  userId?: string
): Promise<void> {
  coldRecognitionTypeByIdCache.set(item.id, item);

  const targetUserId = item.user_id ?? userId ?? auth.currentUser?.uid ?? '';
  const readerUid = auth.currentUser?.uid ?? targetUserId;
  if (targetUserId && recognitionTypesByUserCache.has(targetUserId)) {
    const existing = recognitionTypesByUserCache.get(targetUserId) ?? [];
    const filtered = existing.filter((r) => r.id !== item.id);
    const next = sortRecognitionTypes([...filtered, item]);
    recognitionTypesByUserCache.set(targetUserId, next);
    await persistCatalogSnapshot(targetUserId, next);
    if (readerUid) {
      await setPersistentEntry<PersistedColdRecordWrapper>(
        getColdRecordPersistentKey(readerUid, item.id),
        readerUid,
        { record: stripTemplateForCatalog(item) },
        undefined,
        false
      );
    }
    return;
  }

  const persistedUids: string[] = [];
  for (const [uid, list] of recognitionTypesByUserCache.entries()) {
    if (list.some((r) => r.id === item.id)) {
      const updated = sortRecognitionTypes(list.map((r) => (r.id === item.id ? item : r)));
      recognitionTypesByUserCache.set(uid, updated);
      persistedUids.push(uid);
    }
  }
  for (const uid of persistedUids) {
    const list = recognitionTypesByUserCache.get(uid);
    if (list) {
      await persistCatalogSnapshot(uid, list);
    }
  }

  let updatedPersistedCatalog = false;
  if (targetUserId && persistedUids.length === 0 && !recognitionTypesByUserCache.has(targetUserId)) {
    const persisted = await getPersistentEntry<RecognitionType[]>(
      getCatalogPersistentKey(targetUserId)
    );
    if (Array.isArray(persisted)) {
      const filtered = persisted.filter((r) => r.id !== item.id);
      const next = sortRecognitionTypes([...filtered, stripTemplateForCatalog(item)]);
      await persistCatalogSnapshot(targetUserId, next);
      updatedPersistedCatalog = true;
    }
  }

  if (readerUid) {
    await setPersistentEntry<PersistedColdRecordWrapper>(
      getColdRecordPersistentKey(readerUid, item.id),
      readerUid,
      { record: stripTemplateForCatalog(item) },
      undefined,
      !updatedPersistedCatalog && persistedUids.length === 0
    );
  }
}

async function removeRecognitionTypeFromCache(id: string, userId?: string): Promise<void> {
  recognitionTemplatesByIdCache.delete(id);
  coldRecognitionTypeByIdCache.delete(id);

  const persistedUids = new Set<string>();
  for (const [uid, list] of recognitionTypesByUserCache.entries()) {
    const filtered = list.filter((r) => r.id !== id);
    if (filtered.length !== list.length) {
      recognitionTypesByUserCache.set(uid, filtered);
      persistedUids.add(uid);
    }
  }

  for (const uid of persistedUids) {
    const list = recognitionTypesByUserCache.get(uid);
    if (list) {
      await persistCatalogSnapshot(uid, list);
    }
  }

  const targetUserId = auth.currentUser?.uid ?? userId ?? '';
  if (
    targetUserId &&
    !persistedUids.has(targetUserId) &&
    !recognitionTypesByUserCache.has(targetUserId)
  ) {
    const persisted = await getPersistentEntry<RecognitionType[]>(
      getCatalogPersistentKey(targetUserId)
    );
    if (Array.isArray(persisted)) {
      const filtered = persisted.filter((r) => r.id !== id);
      if (filtered.length !== persisted.length) {
        await persistCatalogSnapshot(targetUserId, filtered);
      }
    }
  }

  if (targetUserId) {
    await deletePersistentEntry(getColdRecordPersistentKey(targetUserId, id), targetUserId);
    await deletePersistentEntry(getTemplatePersistentKey(targetUserId, id), targetUserId);
  }
}

export async function clearColdRecognitionTypeCaches(
  uid: string,
  knownIds: string[] = []
): Promise<void> {
  const coldIds = new Set<string>(knownIds);
  for (const [id] of coldRecognitionTypeByIdCache.entries()) {
    coldIds.add(id);
  }
  coldRecognitionTypeByIdCache.clear();
  if (uid && coldIds.size > 0) {
    const keys = Array.from(coldIds).map((id) => getColdRecordPersistentKey(uid, id));
    await deletePersistentEntries(keys, uid, false);
  }
}

async function migrateLegacyTemplateIfNeeded(
  recognitionId: string,
  template: CertificateTemplate,
  updatedAt = new Date().toISOString()
): Promise<void> {
  const batch = writeBatch(db);
  batch.set(
    doc(db, 'recognition_templates', recognitionId),
    { template, updated_at: updatedAt },
    { merge: true }
  );
  batch.set(
    doc(db, 'recognition_types', recognitionId),
    { template: deleteField(), template_updated_at: updatedAt },
    { merge: true }
  );
  await batch.commit();
}

export function generateRecognitionId(name: string): string {
  const normalized = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // remove accents
    .replace(/[^a-z0-9_-]/g, '-') // replace non-alphanumeric with hyphen
    .replace(/-+/g, '-') // collapse consecutive hyphens
    .replace(/^-/, '')
    .replace(/-$/, ''); // trim leading/trailing hyphens

  return `sct-${normalized || 'custom'}`;
}

export interface GetAllRecognitionTypesOptions {
  forceRefresh?: boolean;
}

export async function getAllRecognitionTypes(
  userId?: string,
  options?: GetAllRecognitionTypesOptions
): Promise<RecognitionType[]> {
  try {
    const targetUserId = userId ?? auth.currentUser?.uid ?? '';
    if (!targetUserId) {
      return [];
    }

    const loadFromServer = async (): Promise<RecognitionType[]> => {
      const q = query(collection(db, 'recognition_types'), where('user_id', '==', targetUserId));
      const snap = await getDocs(q);
      if (snap.empty || snap.docs.length === 0) {
        await persistCatalogSnapshot(targetUserId, [], false);
        return [];
      }

      const legacyPersistPromises: Promise<void>[] = [];
      const items: RecognitionType[] = snap.docs.map((d) => {
        const data = d.data() as Omit<RecognitionType, 'id'>;
        const templateUpdatedAt = data.template_updated_at;
        if (data.template) {
          const migrationTs = templateUpdatedAt ?? new Date().toISOString();
          recognitionTemplatesByIdCache.set(d.id, {
            template: data.template,
            templateVersion: migrationTs
          });
          legacyPersistPromises.push(
            setPersistentEntry<PersistedTemplateWrapper>(
              getTemplatePersistentKey(targetUserId, d.id),
              targetUserId,
              { template: data.template, templateVersion: migrationTs },
              LONG_CACHE_TTL_MS,
              false
            )
          );
          void migrateLegacyTemplateIfNeeded(d.id, data.template, migrationTs).catch((err) => {
            console.warn(`Failed to lazily migrate legacy template for ${d.id}:`, err);
          });
        }
        return {
          id: d.id,
          name: data.name || d.id,
          created_at: data.created_at || new Date().toISOString(),
          ...(data.user_id ? { user_id: data.user_id } : {}),
          ...(templateUpdatedAt ? { template_updated_at: templateUpdatedAt } : {}),
          ...(data.template ? { template: data.template } : {})
        };
      });

      const sorted = sortRecognitionTypes(items);
      await Promise.all([
        ...legacyPersistPromises,
        persistCatalogSnapshot(targetUserId, sorted, false)
      ]);
      return sorted;
    };

    if (options?.forceRefresh) {
      recognitionTypesByUserCache.delete(targetUserId);
      return await recognitionTypesByUserCache.getOrLoad(targetUserId, loadFromServer);
    }

    return await recognitionTypesByUserCache.getOrLoad(targetUserId, async () => {
      const persisted = await getPersistentEntry<RecognitionType[]>(
        getCatalogPersistentKey(targetUserId)
      );
      if (Array.isArray(persisted)) {
        return sortRecognitionTypes(persisted);
      }
      return loadFromServer();
    });
  } catch (error) {
    console.error('Failed to fetch recognition types from Firestore:', error);
    if (options?.forceRefresh) {
      throw error;
    }
    return [];
  }
}

export async function getRecognitionTypeById(id: string): Promise<RecognitionType | null> {
  try {
    let baseRecord = findCachedRecognitionCatalogById(id);
    const currentUid = auth.currentUser?.uid ?? '';

    if (!baseRecord && coldRecognitionTypeByIdCache.has(id)) {
      const coldCached = coldRecognitionTypeByIdCache.get(id) ?? null;
      if (!coldCached) {
        return null;
      }
      baseRecord = coldCached;
    }

    if (!baseRecord && currentUid) {
      const inFlightCatalog = recognitionTypesByUserCache.getInFlight(currentUid);
      if (inFlightCatalog) {
        const list = await inFlightCatalog;
        baseRecord = list.find((item) => item.id === id) ?? null;
      } else if (!recognitionTypesByUserCache.has(currentUid)) {
        const persisted = await getPersistentEntry<RecognitionType[]>(
          getCatalogPersistentKey(currentUid)
        );
        if (Array.isArray(persisted)) {
          const sorted = sortRecognitionTypes(persisted);
          recognitionTypesByUserCache.set(currentUid, sorted);
          baseRecord = sorted.find((item) => item.id === id) ?? null;
        }
      }
    }

    let legacyTemplateFromDoc: CertificateTemplate | undefined = baseRecord?.template;

    if (!baseRecord) {
      baseRecord = await coldRecognitionTypeByIdCache.getOrLoad(id, async () => {
        if (currentUid) {
          const persistedCold = await getPersistentEntry<PersistedColdRecordWrapper>(
            getColdRecordPersistentKey(currentUid, id)
          );
          if (persistedCold && 'record' in persistedCold) {
            return persistedCold.record;
          }
        }

        const docRef = doc(db, 'recognition_types', id);
        const snap = await getDoc(docRef);
        if (!snap.exists()) {
          if (currentUid) {
            await setPersistentEntry<PersistedColdRecordWrapper>(
              getColdRecordPersistentKey(currentUid, id),
              currentUid,
              { record: null },
              undefined,
              false
            );
          }
          return null;
        }
        const data = snap.data() as Omit<RecognitionType, 'id'>;
        const record: RecognitionType = {
          id: snap.id,
          name: data.name || snap.id,
          created_at: data.created_at || new Date().toISOString(),
          ...(data.user_id ? { user_id: data.user_id } : {}),
          ...(data.template_updated_at ? { template_updated_at: data.template_updated_at } : {}),
          ...(data.template ? { template: data.template } : {})
        };
        const recordScopeUid = currentUid || record.user_id || '';
        if (recordScopeUid) {
          await setPersistentEntry<PersistedColdRecordWrapper>(
            getColdRecordPersistentKey(recordScopeUid, id),
            recordScopeUid,
            { record: stripTemplateForCatalog(record) },
            undefined,
            false
          );
        }
        return record;
      });
      if (!baseRecord) {
        return null;
      }
      legacyTemplateFromDoc = baseRecord.template;
    }

    const templateUid = currentUid || baseRecord.user_id || '';
    const expectedTemplateVersion = baseRecord.template_updated_at;

    // ETag check on RAM template entry: evict if template_updated_at advanced
    const existingRamTemplate = recognitionTemplatesByIdCache.get(id);
    if (
      existingRamTemplate &&
      !isTemplateVersionFresh(existingRamTemplate.templateVersion, expectedTemplateVersion)
    ) {
      recognitionTemplatesByIdCache.delete(id);
    }

    const cachedEntry = await recognitionTemplatesByIdCache.getOrLoad(id, async () => {
      if (templateUid) {
        const persistedTemplate = await getPersistentEntry<PersistedTemplateWrapper>(
          getTemplatePersistentKey(templateUid, id)
        );
        if (
          persistedTemplate &&
          'template' in persistedTemplate &&
          isTemplateVersionFresh(persistedTemplate.templateVersion, expectedTemplateVersion)
        ) {
          return {
            template: persistedTemplate.template,
            templateVersion: persistedTemplate.templateVersion
          };
        }
      }

      try {
        const templateSnap = await getDoc(doc(db, 'recognition_templates', id));
        if (templateSnap && templateSnap.exists()) {
          const templateData = templateSnap.data() as
            | { template?: CertificateTemplate; updated_at?: string }
            | undefined;
          if (templateData?.template) {
            const resolvedVersion = expectedTemplateVersion ?? templateData.updated_at;
            if (templateUid) {
              await setPersistentEntry<PersistedTemplateWrapper>(
                getTemplatePersistentKey(templateUid, id),
                templateUid,
                {
                  template: templateData.template,
                  ...(resolvedVersion ? { templateVersion: resolvedVersion } : {})
                },
                LONG_CACHE_TTL_MS,
                false
              );
            }
            return {
              template: templateData.template,
              templateVersion: resolvedVersion
            };
          }
        }
      } catch (templateErr) {
        console.warn(`Failed to fetch decoupled template for ${id}, falling back:`, templateErr);
        return { template: legacyTemplateFromDoc ?? null };
      }

      if (legacyTemplateFromDoc) {
        const migrationTs = expectedTemplateVersion ?? new Date().toISOString();
        void migrateLegacyTemplateIfNeeded(id, legacyTemplateFromDoc, migrationTs).catch((err) => {
          console.warn(`Failed to lazily migrate legacy template for ${id}:`, err);
        });
        if (templateUid) {
          await setPersistentEntry<PersistedTemplateWrapper>(
            getTemplatePersistentKey(templateUid, id),
            templateUid,
            { template: legacyTemplateFromDoc, templateVersion: migrationTs },
            LONG_CACHE_TTL_MS,
            false
          );
        }
        return { template: legacyTemplateFromDoc, templateVersion: migrationTs };
      }

      if (templateUid) {
        await setPersistentEntry<PersistedTemplateWrapper>(
          getTemplatePersistentKey(templateUid, id),
          templateUid,
          {
            template: null,
            ...(expectedTemplateVersion ? { templateVersion: expectedTemplateVersion } : {})
          },
          LONG_CACHE_TTL_MS,
          false
        );
      }
      return { template: null, templateVersion: expectedTemplateVersion };
    });

    return {
      ...stripTemplateForCatalog(baseRecord),
      ...(cachedEntry.template ? { template: cachedEntry.template } : {})
    };
  } catch (error) {
    console.error(`Failed to fetch recognition type ${id}:`, error);
    return null;
  }
}

export async function createRecognitionType(
  data: CreateRecognitionTypeParams,
  userId?: string
): Promise<RecognitionType> {
  const id = generateRecognitionId(data.name);
  const targetUserId = data.user_id ?? userId ?? auth.currentUser?.uid ?? '';
  const newRecognition: RecognitionType = {
    id,
    name: data.name.trim(),
    created_at: new Date().toISOString(),
    ...(targetUserId ? { user_id: targetUserId } : {})
  };

  await setDoc(doc(db, 'recognition_types', id), newRecognition);
  recognitionTemplatesByIdCache.set(id, { template: null });
  const readerUid = auth.currentUser?.uid ?? targetUserId;
  if (readerUid) {
    await setPersistentEntry<PersistedTemplateWrapper>(
      getTemplatePersistentKey(readerUid, id),
      readerUid,
      { template: null },
      LONG_CACHE_TTL_MS,
      false
    );
  }
  await upsertRecognitionTypeInCache(newRecognition, targetUserId);
  return newRecognition;
}

export async function updateRecognitionType(
  id: string,
  data: UpdateRecognitionTypeParams,
  userId?: string
): Promise<RecognitionType> {
  let cached = findCachedRecognitionCatalogById(id) ?? coldRecognitionTypeByIdCache.get(id) ?? null;
  const fallbackUid = auth.currentUser?.uid ?? userId ?? cached?.user_id ?? '';

  if (!cached && fallbackUid) {
    const persistedCatalog = await getPersistentEntry<RecognitionType[]>(
      getCatalogPersistentKey(fallbackUid)
    );
    if (Array.isArray(persistedCatalog)) {
      cached = persistedCatalog.find((item) => item.id === id) ?? null;
    }
    if (!cached) {
      const persistedCold = await getPersistentEntry<PersistedColdRecordWrapper>(
        getColdRecordPersistentKey(fallbackUid, id)
      );
      if (persistedCold?.record) {
        cached = persistedCold.record;
      }
    }
  }

  const targetUserId = userId ?? cached?.user_id ?? auth.currentUser?.uid ?? '';
  const createdAt = cached?.created_at ?? new Date().toISOString();
  const catalogUpdate: RecognitionType = {
    id,
    name: data.name.trim(),
    created_at: createdAt,
    ...(targetUserId ? { user_id: targetUserId } : {}),
    ...(cached?.template_updated_at ? { template_updated_at: cached.template_updated_at } : {})
  };

  await setDoc(doc(db, 'recognition_types', id), catalogUpdate, { merge: true });

  const cachedTemplate = recognitionTemplatesByIdCache.get(id)?.template ?? cached?.template;
  const updated: RecognitionType = {
    ...catalogUpdate,
    ...(cachedTemplate ? { template: cachedTemplate } : {})
  };
  await upsertRecognitionTypeInCache(updated, targetUserId);
  return updated;
}

export async function deleteRecognitionType(id: string): Promise<void> {
  await deleteDoc(doc(db, 'recognition_types', id));
  try {
    await deleteDoc(doc(db, 'recognition_templates', id));
  } catch {
    // Ignore if decoupled template document does not exist
  }
  await removeRecognitionTypeFromCache(id);
}

export async function saveCertificateTemplate(
  recognitionId: string,
  template: CertificateTemplate
): Promise<void> {
  if (
    template.background_url &&
    template.background_url.length > MAX_FIRESTORE_TEMPLATE_BYTES
  ) {
    throw new Error(
      'La imagen de fondo excede el límite máximo de almacenamiento permitido (1 MB). Por favor suba una imagen más ligera.'
    );
  }
  const updatedAt = new Date().toISOString();
  await migrateLegacyTemplateIfNeeded(recognitionId, template, updatedAt);
  recognitionTemplatesByIdCache.set(recognitionId, {
    template,
    templateVersion: updatedAt
  });

  const cached =
    findCachedRecognitionCatalogById(recognitionId) ??
    coldRecognitionTypeByIdCache.get(recognitionId);
  const targetUserId = auth.currentUser?.uid ?? cached?.user_id ?? '';
  if (targetUserId) {
    await setPersistentEntry<PersistedTemplateWrapper>(
      getTemplatePersistentKey(targetUserId, recognitionId),
      targetUserId,
      { template, templateVersion: updatedAt },
      LONG_CACHE_TTL_MS,
      !cached
    );
  }

  if (cached) {
    await upsertRecognitionTypeInCache(
      { ...cached, template, template_updated_at: updatedAt },
      cached.user_id
    );
  }
}

export * from './imageProcessor';
