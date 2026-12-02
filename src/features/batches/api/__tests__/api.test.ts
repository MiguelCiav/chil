import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getHierarchyData,
  createBatch,
  createBatchWithMembers,
  updateBatch,
  deleteBatch,
  getAllBatches,
  getBatchById,
  createMember,
  updateMember,
  batchUpdateMembers,
  batchSaveMembers,
  saveBatchMemberUpdates,
  deleteBatchMember,
  getMembersByBatchId,
  getMembersByBatchIds,
  getAllMembers,
  getMemberDocId,
  commitChunkedBatches,
  generateSecureBatchId,
  saveScraperSession,
  getScraperSessionStatus,
  clearScraperSession,
  purgeLegacyScraperStorage,
  isScraperSessionError,
  getMemberStatus,
  getRecognitionBadgeStyle,
  getRecognitionName,
  exportMembersToCSV,
  generateRecognitionCode,
  assignBatchRecognitionCodes,
  mergeBatches,
  isGenericIdentity
} from '../index';
import * as firestore from 'firebase/firestore';
import * as functionsSdk from 'firebase/functions';
import { clearAllSessionCaches } from '../../../../lib/sessionCache';
import {
  createInMemoryPersistentAdapter,
  setPersistentCacheAdapterForTests
} from '../../../../lib/persistentCache';

const createStorageMock = () => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    }
  };
};

const localStorageMock = createStorageMock();
const sessionStorageMock = createStorageMock();

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
  writable: true
});

Object.defineProperty(window, 'sessionStorage', {
  value: sessionStorageMock,
  writable: true
});

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    getFirestore: vi.fn(() => ({})),
    collection: vi.fn((_db, name) => ({ id: name })),
    doc: vi.fn((_db, coll, id) => ({ id, path: `${coll}/${id}` })),
    getDocs: vi.fn(),
    getDoc: vi.fn(),
    setDoc: vi.fn(),
    updateDoc: vi.fn(),
    query: vi.fn(),
    where: vi.fn(),
    writeBatch: vi.fn(() => ({
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined)
    })),
    deleteDoc: vi.fn()
  };
});

vi.mock('firebase/functions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/functions')>();
  return {
    ...actual,
    getFunctions: vi.fn(() => ({})),
    httpsCallable: vi.fn()
  };
});

vi.mock('../../../../lib/firebase', () => ({
  auth: { currentUser: { uid: 'test-user-uid' } },
  db: {},
  functions: {}
}));

describe('Batches API Layer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  describe('getHierarchyData', () => {
    it('returns normalized regions, districts, and groups from bundled hierarchy.json with 0 Firestore reads or writes', async () => {
      const data = await getHierarchyData();

      expect(firestore.getDocs).not.toHaveBeenCalled();
      expect(firestore.writeBatch).not.toHaveBeenCalled();

      expect(data.regions.length).toBeGreaterThanOrEqual(12);
      expect(data.districts.length).toBeGreaterThanOrEqual(71);
      expect(data.groups.length).toBeGreaterThanOrEqual(199);

      expect(data.regions[0]).toMatchObject({ id: 0, name: 'No aplica' });
      expect(data.districts[0]).toMatchObject({ id: 0, name: 'No aplica', region_id: 0 });
      expect(data.groups[0]).toMatchObject({ id: 0, name: 'No aplica', district_id: 0 });

      for (let i = 1; i < data.regions.length; i++) {
        expect(data.regions[i].id).toBeGreaterThan(data.regions[i - 1].id);
      }
      for (let i = 1; i < data.districts.length; i++) {
        expect(data.districts[i].id).toBeGreaterThan(data.districts[i - 1].id);
      }
      for (let i = 1; i < data.groups.length; i++) {
        expect(data.groups[i].id).toBeGreaterThan(data.groups[i - 1].id);
      }
    });

    it('returns shallow copies on repeat calls so caller mutations do not corrupt the cached dataset', async () => {
      const first = await getHierarchyData();
      const originalRegionCount = first.regions.length;
      first.regions.push({ id: 9999, name: 'Mutated Region' });

      const second = await getHierarchyData();
      expect(second.regions).toHaveLength(originalRegionCount);
      expect(second.regions).not.toBe(first.regions);
      expect(second.districts).toEqual(first.districts);
      expect(second.groups).toEqual(first.groups);
      expect(firestore.getDocs).not.toHaveBeenCalled();
    });
  });

  describe('Batch CRUD & Chunked Operations', () => {
    it('generates a collision-resistant 9-digit batch ID between 100,000,000 and 999,999,999', () => {
      for (let i = 0; i < 20; i++) {
        const id = generateSecureBatchId();
        expect(id).toBeGreaterThanOrEqual(100_000_000);
        expect(id).toBeLessThanOrEqual(999_999_999);
      }
    });

    it('creates a new batch with 9-digit secure numeric ID and recognition type', async () => {
      vi.mocked(firestore.setDoc).mockResolvedValueOnce();

      const newBatch = await createBatch({
        comment: 'Nuevo lote',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        recognition_duration: '3 años'
      });

      expect(newBatch.comment).toBe('Nuevo lote');
      expect(newBatch.id).toBeGreaterThanOrEqual(100_000_000);
      expect(newBatch.id).toBeLessThanOrEqual(999_999_999);
      expect(newBatch.recognition_type).toBe('sct-wood-badge');
      expect(newBatch.recognition_duration).toBe('3 años');
      expect(firestore.setDoc).toHaveBeenCalled();
    });

    it('safely handles missing or NaN hierarchy IDs when creating batch', async () => {
      vi.mocked(firestore.setDoc).mockResolvedValueOnce();

      const newBatch = await createBatch({
        region_id: NaN,
        district_id: NaN,
        group_id: NaN,
        recognition_type: 'sct-wood-badge'
      });

      expect(newBatch.region_id).toBe(0);
      expect(newBatch.district_id).toBe(0);
      expect(newBatch.group_id).toBe(0);
      const writtenObject = vi.mocked(firestore.setDoc).mock.calls[0][1] as Record<string, unknown>;
      expect(Number.isNaN(writtenObject.region_id)).toBe(false);
      expect(writtenObject.region_id).toBe(0);
    });

    it('updates an existing batch preserving created_at date and recomputing summary on territory change', async () => {
      clearAllSessionCaches();
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({
          id: 1234,
          region_id: 2,
          district_id: 20,
          group_id: 200,
          created_at: '2026-01-01T00:00:00.000Z'
        })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.updateDoc).mockResolvedValueOnce();

      const updated = await updateBatch(1234, {
        comment: 'Lote modificado',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge'
      });

      expect(updated.created_at).toBe('2026-01-01T00:00:00.000Z');
      expect(updated.comment).toBe('Lote modificado');
      expect(updated.summary?.version).toBe(1);
      expect(firestore.updateDoc).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/1234' }),
        expect.objectContaining({ comment: 'Lote modificado', updated_at: expect.any(String) })
      );
    });

    it('updates an uncreated batch setting fresh created_at date', async () => {
      clearAllSessionCaches();
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => false,
        data: () => null
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);
      vi.mocked(firestore.updateDoc).mockResolvedValueOnce();

      const updated = await updateBatch(5678, {
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-promesa'
      });

      expect(updated.created_at).toBeDefined();
      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    });

    it('retrieves all batches sorted by creation date descending', async () => {
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        forEach: (cb: (doc: { data: () => unknown }) => void) => {
          const batches = [
            { id: 1, created_at: '2026-01-01T00:00:00.000Z' },
            { id: 2, created_at: '2026-02-01T00:00:00.000Z' }
          ];
          batches.forEach((b) => cb({ data: () => b }));
        }
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const all = await getAllBatches();
      expect(all[0].id).toBe(2);
      expect(all[1].id).toBe(1);
    });

    it('retrieves single batch by id', async () => {
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 999, comment: 'Encontrado' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      const b = await getBatchById(999);
      expect(b?.id).toBe(999);
    });

    it('deletes batch and all its associated scout members atomically', async () => {
      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      const mockMemberDocRef = { id: '101_V-111' };
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        forEach: (cb: (doc: { ref: typeof mockMemberDocRef }) => void) => {
          cb({ ref: mockMemberDocRef });
        }
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      await deleteBatch(101);

      expect(deleteMock).toHaveBeenCalledWith(mockMemberDocRef);
      expect(deleteMock).toHaveBeenCalledWith(expect.objectContaining({ path: 'batches/101' }));
      expect(commitMock).toHaveBeenCalledTimes(1);
    });

    it('commits operations in chunks when exceeding 450 items in commitChunkedBatches', async () => {
      const setMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockImplementation(
        () =>
          ({
            set: setMock,
            delete: vi.fn(),
            commit: commitMock
          }) as unknown as ReturnType<typeof firestore.writeBatch>
      );

      // 1000 operations -> should split into 3 batches: 450 + 450 + 100
      const operations = Array.from({ length: 1000 }, (_, idx) => (batch: firestore.WriteBatch) => {
        batch.set({ id: `doc-${idx}` } as unknown as firestore.DocumentReference, { idx });
      });

      await commitChunkedBatches(operations);

      expect(firestore.writeBatch).toHaveBeenCalledTimes(3);
      expect(commitMock).toHaveBeenCalledTimes(3);
      expect(setMock).toHaveBeenCalledTimes(1000);
    });
  });

  describe('mergeBatches operation', () => {
    it('throws error when fewer than 2 batch IDs are provided', async () => {
      await expect(mergeBatches({ batchIds: [1] })).rejects.toThrow(
        'Se requieren al menos 2 lotes para fusionar'
      );
      await expect(mergeBatches({ batchIds: [] })).rejects.toThrow(
        'Se requieren al menos 2 lotes para fusionar'
      );
    });

    it('throws error when fewer than 2 valid batches exist in Firestore', async () => {
      vi.mocked(firestore.getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => ({ id: 101, created_at: '2026-08-01T00:00:00.000Z' })
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>)
        .mockResolvedValueOnce({
          exists: () => false,
          data: () => null
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      await expect(mergeBatches({ batchIds: [101, 102] })).rejects.toThrow(
        'No se encontraron suficientes lotes válidos para fusionar'
      );
    });

    it('merges batches: computes newest timestamp, reassigns members with composite IDs, deletes old docs and creates merged batch', async () => {
      const batch1 = {
        id: 101,
        comment: 'Lote Uno',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        recognition_duration: '3 años',
        unit_scope: 'manada',
        created_at: '2026-08-01T10:00:00.000Z',
        user_id: 'user-1'
      };
      const batch2 = {
        id: 102,
        comment: 'Lote Dos',
        region_id: 1,
        district_id: 10,
        group_id: 200,
        recognition_type: 'sct-wood-badge',
        recognition_duration: '3 años',
        unit_scope: 'tropa',
        created_at: '2026-08-15T12:00:00.000Z',
        user_id: 'user-1'
      };

      // Mock getBatchById for 101 and 102
      vi.mocked(firestore.getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => batch1
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => batch2
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      // Members for batch 101 and 102
      const member1 = {
        identity: 'V-111',
        batch_id: 101,
        group_id: 100,
        first_names: 'Ana',
        last_names: 'Perez'
      };
      const member2 = {
        identity: 'V-222',
        batch_id: 102,
        group_id: 200,
        first_names: 'Luis',
        last_names: 'Gomez'
      };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          forEach: (cb: (doc: { data: () => unknown }) => void) => {
            cb({ data: () => member1 });
          }
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          forEach: (cb: (doc: { data: () => unknown }) => void) => {
            cb({ data: () => member2 });
          }
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const setMock = vi.fn();
      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      const result = await mergeBatches({
        batchIds: [101, 102],
        newComment: 'Lote consolidado agosto'
      });

      // Validations:
      // 1. Result batch structure
      expect(result.id).toBeGreaterThanOrEqual(100_000_000);
      expect(result.comment).toBe('Lote consolidado agosto');
      expect(result.created_at).toBe('2026-08-15T12:00:00.000Z');
      expect(result.region_id).toBe(1);
      expect(result.district_id).toBe(10);
      expect(result.group_id).toBe(0);
      expect(result.unit_scope).toBe('mixed');
      expect(result.recognition_type).toBe('sct-wood-badge');

      // 2. batchOp.set called for new batch
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: `batches/${result.id}` }),
        result
      );

      // 3. Member reassignment with composite doc IDs and original group preserved
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: `scout_members/${result.id}_V-111` }),
        expect.objectContaining({
          batch_id: result.id,
          group_id: 100,
          identity: 'V-111'
        })
      );
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: `scout_members/${result.id}_V-222` }),
        expect.objectContaining({
          batch_id: result.id,
          group_id: 200,
          identity: 'V-222'
        })
      );

      // 4. Old member docs and old batches deleted
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/101_V-111' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/102_V-222' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/101' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/102' })
      );

      // 5. Atomic commit executed
      expect(commitMock).toHaveBeenCalledTimes(1);
      expect(result.code_mode).toBe('auto');
    });

    it('rejects duplicate batchIds that reduce below 2 distinct batches', async () => {
      await expect(mergeBatches({ batchIds: [101, 101] })).rejects.toThrow(
        'Se requieren al menos 2 lotes para fusionar'
      );
    });

    it('deduplicates colliding cedulas deterministically regardless of selection order and resolves mixed code_mode to manual', async () => {
      clearAllSessionCaches();
      const activeBatch = {
        id: 201,
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        code_mode: 'manual' as const,
        created_at: '2026-08-01T10:00:00.000Z',
        user_id: 'user-merge'
      };
      const pendingBatch = {
        id: 202,
        region_id: 1,
        district_id: 10,
        group_id: 0,
        recognition_type: 'sct-wood-badge',
        code_mode: 'auto' as const,
        created_at: '2026-08-20T10:00:00.000Z',
        user_id: 'user-merge'
      };

      vi.mocked(firestore.getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => activeBatch
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => pendingBatch
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [
            {
              id: '201_12345678',
              data: () => ({
                identity: '12345678',
                first_names: 'Ana',
                last_names: 'Activa',
                birth_date: '2005-01-01',
                member_type: 'young',
                status: 'active',
                recognition_code: 'SP-001',
                batch_id: 201,
                group_id: 100
              })
            }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [
            {
              id: '202_V-12.345.678',
              data: () => ({
                identity: 'V-12.345.678',
                first_names: 'Usuario',
                last_names: 'No Registrado',
                birth_date: '1990-01-01',
                member_type: 'young',
                status: 'pending',
                batch_id: 202,
                group_id: 0
              })
            }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const setMock = vi.fn();
      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      const merged = await mergeBatches({ batchIds: [201, 202] }, 'user-merge');
      expect(merged.code_mode).toBe('manual');
      // 1 batch set + 1 surviving member set
      expect(setMock).toHaveBeenCalledTimes(2);
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: `scout_members/${merged.id}_12345678` }),
        expect.objectContaining({ status: 'active', recognition_code: 'SP-001' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/201_12345678' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/202_V-12.345.678' })
      );
    });
  });

  describe('Member CRUD & Composite Key Operations', () => {
    const mockMember = {
      identity: 'V-12345678',
      first_names: 'Juan',
      last_names: 'Perez',
      birth_date: '2000-01-01',
      member_type: 'young' as const,
      status: 'active' as const,
      batch_id: 100
    };

    it('constructs deterministic composite member doc IDs avoiding collisions across batches and S/C identities', () => {
      expect(getMemberDocId({ identity: 'V-12345678', batch_id: 100 })).toBe('100_V-12345678');
      expect(getMemberDocId({ identity: 'V-12345678', batch_id: 200 })).toBe('200_V-12345678');
      expect(getMemberDocId({ identity: 'S/C', batch_id: 100, recognition_code: 'REC-001' })).toBe('100_REC-001');
      expect(getMemberDocId({ identity: 'S/C', batch_id: 100, recognition_code: 'REC-002' })).toBe('100_REC-002');
      expect(
        getMemberDocId({ identity: 'S/C', batch_id: 100, first_names: 'Ana', last_names: 'Perez' })
      ).toBe('100_SC_ANA_PEREZ');
      expect(
        getMemberDocId({ identity: 'S/C', batch_id: 100, first_names: 'Beto', last_names: 'Gomez' })
      ).toBe('100_SC_BETO_GOMEZ');
    });

    it('creates a scout member with composite key, atomic batch summary update, and without undefined fields', async () => {
      clearAllSessionCaches();
      const setMock = vi.fn();
      const updateMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        update: updateMock,
        delete: vi.fn(),
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 100, region_id: 0, district_id: 0, group_id: 0, created_at: '2026-01-01T00:00:00.000Z' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      const res = await createMember({
        ...mockMember,
        email: undefined,
        phone: undefined,
        exceptional_reason: undefined
      });
      expect(res.identity).toBe('V-12345678');
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/100_V-12345678' }),
        expect.not.objectContaining({
          email: undefined,
          phone: undefined,
          exceptional_reason: undefined
        })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/100' }),
        expect.objectContaining({
          summary: expect.objectContaining({ version: 1, member_count: 1, eligible_count: 1 }),
          updated_at: expect.any(String)
        })
      );
      expect(commitMock).toHaveBeenCalledTimes(1);
      const writtenObject = setMock.mock.calls[0][1] as Record<string, unknown>;
      Object.keys(writtenObject).forEach((key) => {
        expect(writtenObject[key]).not.toBeUndefined();
      });
    });

    it('persists explicit numeric 0 for region_id, district_id, and group_id when provided', async () => {
      clearAllSessionCaches();
      const setMock = vi.fn();
      const updateMock = vi.fn();
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        update: updateMock,
        delete: vi.fn(),
        commit: vi.fn().mockResolvedValue(undefined)
      } as unknown as ReturnType<typeof firestore.writeBatch>);
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 100, region_id: 0, district_id: 0, group_id: 0, created_at: '2026-01-01T00:00:00.000Z' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      await createMember({
        ...mockMember,
        region_id: 0,
        district_id: 0,
        group_id: 0
      });
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/100_V-12345678' }),
        expect.objectContaining({
          region_id: 0,
          district_id: 0,
          group_id: 0
        })
      );
    });

    it('updates a scout member using composite key and atomic batch summary update without undefined fields', async () => {
      clearAllSessionCaches();
      const setMock = vi.fn();
      const updateMock = vi.fn();
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        update: updateMock,
        delete: vi.fn(),
        commit: vi.fn().mockResolvedValue(undefined)
      } as unknown as ReturnType<typeof firestore.writeBatch>);
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 100, region_id: 0, district_id: 0, group_id: 0, created_at: '2026-01-01T00:00:00.000Z' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      const res = await updateMember({
        ...mockMember,
        recognition_code: 'REC-ABC123',
        email: undefined,
        phone: undefined
      });
      expect(res.identity).toBe('V-12345678');
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/100_V-12345678' }),
        expect.objectContaining({ recognition_code: 'REC-ABC123' })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/100' }),
        expect.objectContaining({ summary: expect.objectContaining({ version: 1, member_count: 1 }) })
      );
      const writtenObject = setMock.mock.calls[0][1] as Record<string, unknown>;
      Object.keys(writtenObject).forEach((key) => {
        expect(writtenObject[key]).not.toBeUndefined();
      });
    });

    it('persists members in chunks via batchUpdateMembers / batchSaveMembers with batch summary in final chunk', async () => {
      clearAllSessionCaches();
      const setMock = vi.fn();
      const updateMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockImplementation(
        () =>
          ({
            set: setMock,
            update: updateMock,
            delete: vi.fn(),
            commit: commitMock
          }) as unknown as ReturnType<typeof firestore.writeBatch>
      );
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 100, region_id: 0, district_id: 0, group_id: 0, created_at: '2026-01-01T00:00:00.000Z' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      const largeMembersList = Array.from({ length: 500 }, (_, idx) => ({
        ...mockMember,
        identity: `V-${10000000 + idx}`,
        recognition_code: `REC-${idx}`
      }));

      const saved = await batchUpdateMembers(largeMembersList, 'user-123');
      expect(saved).toHaveLength(500);
      expect(batchSaveMembers).toBe(batchUpdateMembers);
      // 500 member sets + 1 batch summary update = 501 ops -> 2 chunks (450 + 51)
      expect(firestore.writeBatch).toHaveBeenCalledTimes(2);
      expect(commitMock).toHaveBeenCalledTimes(2);
      expect(setMock).toHaveBeenCalledTimes(500);
      expect(updateMock).toHaveBeenCalledTimes(1);
    });

    it('deletes a scout member by exact doc ID atomically with batch summary update without evicting other S/C members from cache', async () => {
      clearAllSessionCaches();
      const batch700 = {
        id: 700,
        region_id: 0,
        district_id: 0,
        group_id: 0,
        created_at: '2026-01-01T00:00:00.000Z',
        user_id: 'uid-del'
      };
      const sc1 = {
        ...mockMember,
        identity: 'S/C',
        recognition_code: 'REC-SC0001',
        first_names: 'Ana',
        batch_id: 700,
        user_id: 'uid-del'
      };
      const sc2 = {
        ...mockMember,
        identity: 'S/C',
        recognition_code: 'REC-SC0002',
        first_names: 'Beto',
        batch_id: 700,
        user_id: 'uid-del'
      };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [{ data: () => batch700 }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [
            { id: '700_REC-SC0001', data: () => sc1 },
            { id: '700_REC-SC0002', data: () => sc2 }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const loaded = await getAllMembers('uid-del');
      expect(loaded).toHaveLength(2);

      const deleteMock = vi.fn();
      const updateMock = vi.fn();
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: vi.fn(),
        update: updateMock,
        delete: deleteMock,
        commit: vi.fn().mockResolvedValue(undefined)
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      await deleteBatchMember(sc1, 'uid-del');

      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/700_REC-SC0001' })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/700' }),
        expect.objectContaining({ summary: expect.objectContaining({ member_count: 1 }) })
      );
      const remaining = await getAllMembers('uid-del');
      expect(remaining).toHaveLength(1);
      expect(remaining[0].recognition_code).toBe('REC-SC0002');
    });

    it('deletes legacy non-canonical Firestore doc ID recorded on read', async () => {
      clearAllSessionCaches();
      const legacyMember = {
        ...mockMember,
        identity: '12345678',
        batch_id: 701,
        user_id: 'uid-legacy'
      };

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [{ id: 'LEGACY_RAW_12345678', data: () => legacyMember }]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      vi.mocked(firestore.getDoc).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ id: 701, region_id: 0, district_id: 0, group_id: 0, created_at: '2026-01-01T00:00:00.000Z' })
      } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      await getMembersByBatchId(701, 'uid-legacy');

      const deleteMock = vi.fn();
      const updateMock = vi.fn();
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: vi.fn(),
        update: updateMock,
        delete: deleteMock,
        commit: vi.fn().mockResolvedValue(undefined)
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      await deleteBatchMember(legacyMember, 'uid-legacy');

      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/LEGACY_RAW_12345678' })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/701' }),
        expect.objectContaining({ summary: expect.objectContaining({ member_count: 0 }) })
      );
    });

    it('atomically migrates member doc ID and swaps warm session cache via saveBatchMemberUpdates', async () => {
      clearAllSessionCaches();
      const batch702 = {
        id: 702,
        region_id: 0,
        district_id: 0,
        group_id: 0,
        created_at: '2026-01-01T00:00:00.000Z',
        user_id: 'uid-mig'
      };
      const previousMember = {
        ...mockMember,
        identity: '11111119',
        status: 'pending' as const,
        batch_id: 702,
        user_id: 'uid-mig'
      };
      const nextMember = {
        ...previousMember,
        identity: '11111118'
      };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [{ data: () => batch702 }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [{ id: '702_11111119', data: () => previousMember }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      await getAllMembers('uid-mig');

      const setMock = vi.fn();
      const updateMock = vi.fn();
      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        update: updateMock,
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      await saveBatchMemberUpdates([{ previous: previousMember, next: nextMember }], 'uid-mig');

      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/702_11111118' }),
        expect.objectContaining({ identity: '11111118' })
      );
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/702_11111119' })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/702' }),
        expect.objectContaining({ summary: expect.objectContaining({ member_count: 1, pending_count: 1 }) })
      );
      expect(commitMock).toHaveBeenCalledTimes(1);

      const cached = await getAllMembers('uid-mig');
      expect(cached).toHaveLength(1);
      expect(cached[0].identity).toBe('11111118');
    });

    it('preserves distinct people sharing the same manual recognition_code and suppresses normalized V- drafts', async () => {
      clearAllSessionCaches();
      const personA = {
        ...mockMember,
        identity: '11111111',
        recognition_code: 'SP-001',
        first_names: 'Juan',
        batch_id: 703
      };
      const personB = {
        ...mockMember,
        identity: '22222222',
        recognition_code: 'SP-001',
        first_names: 'Maria',
        batch_id: 703
      };
      const staleDraftA = {
        ...mockMember,
        identity: 'V-11.111.111',
        recognition_code: '',
        first_names: 'Juan Draft',
        batch_id: 703
      };

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [
          { id: '703_11111111', data: () => personA },
          { id: '703_22222222', data: () => personB },
          { id: '703_V-11.111.111', data: () => staleDraftA }
        ]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getMembersByBatchId(703);
      expect(list).toHaveLength(2);
      expect(list.map((m) => m.identity).sort()).toEqual(['11111111', '22222222']);
    });

    it('gets members by batch ID', async () => {
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        forEach: (cb: (doc: { data: () => unknown }) => void) => {
          cb({ data: () => mockMember });
        }
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getMembersByBatchId(100);
      expect(list).toHaveLength(1);
      expect(list[0].identity).toBe('V-12345678');
    });

    it('gets all members via unified per-batch cache without duplicate batch reads', async () => {
      clearAllSessionCaches();
      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [{ data: () => ({ id: 100, created_at: '2026-01-01T00:00:00.000Z', user_id: 'test-user-uid' }) }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [{ data: () => mockMember }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getAllMembers('test-user-uid');
      expect(list).toHaveLength(1);
      expect(list[0].identity).toBe('V-12345678');
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
      // Repeat call served from per-batch cache with 0 Firestore reads
      const repeat = await getAllMembers('test-user-uid');
      expect(repeat).toHaveLength(1);
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
    });

    it('returns empty array when target user is empty or has no batches', async () => {
      clearAllSessionCaches();
      const listEmptyUser = await getAllMembers('');
      expect(listEmptyUser).toEqual([]);

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const listNoMembers = await getAllMembers('no-member-user');
      expect(listNoMembers).toEqual([]);
    });

    it('identifies generic identities correctly via isGenericIdentity', () => {
      expect(isGenericIdentity(undefined)).toBe(true);
      expect(isGenericIdentity('')).toBe(true);
      expect(isGenericIdentity('  ')).toBe(true);
      expect(isGenericIdentity('S/C')).toBe(true);
      expect(isGenericIdentity('s/c')).toBe(true);
      expect(isGenericIdentity('N/A')).toBe(true);
      expect(isGenericIdentity('NO_DISPONIBLE')).toBe(true);
      expect(isGenericIdentity('SIN CEDULA')).toBe(true);
      expect(isGenericIdentity('NONE')).toBe(true);
      expect(isGenericIdentity('V-12345678')).toBe(false);
      expect(isGenericIdentity('32991058')).toBe(false);
    });

    it('preserves multiple members with generic identity (S/C) with distinct recognition codes in getMembersByBatchId', async () => {
      const member1 = { ...mockMember, identity: 'S/C', recognition_code: 'CCRL-01', first_names: 'Ana' };
      const member2 = { ...mockMember, identity: 'S/C', recognition_code: 'CCRL-02', first_names: 'Beto' };

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [
          { id: '100_CCRL-01', ref: { id: '100_CCRL-01' }, data: () => member1 },
          { id: '100_CCRL-02', ref: { id: '100_CCRL-02' }, data: () => member2 }
        ]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getMembersByBatchId(100);
      expect(list).toHaveLength(2);
      expect(list.map((m) => m.recognition_code)).toEqual(['CCRL-01', 'CCRL-02']);
    });

    it('executes getMembersByBatchId as a pure read operation without calling deleteDoc even if duplicate records exist', async () => {
      const finalized = { ...mockMember, identity: '32991058', recognition_code: 'REC-FINAL', first_names: 'Rayel' };
      const staleDraft = { ...mockMember, identity: '32991058', recognition_code: '', first_names: 'Rayel' };
      const deleteDocMock = vi.mocked(firestore.deleteDoc);

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [
          { id: '100_REC-FINAL', ref: { id: '100_REC-FINAL' }, data: () => finalized },
          { id: '32991058', ref: { id: '32991058' }, data: () => staleDraft }
        ]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getMembersByBatchId(100);
      expect(list).toHaveLength(1);
      expect(list[0].recognition_code).toBe('REC-FINAL');
      expect(deleteDocMock).not.toHaveBeenCalled();
    });

    it('preserves multiple members with generic identity across batches in getAllMembers', async () => {
      clearAllSessionCaches();
      const member1 = { ...mockMember, identity: 'S/C', recognition_code: 'CCRL-01', first_names: 'Ana', batch_id: 100 };
      const member2 = { ...mockMember, identity: 'S/C', recognition_code: 'CCRL-02', first_names: 'Beto', batch_id: 100 };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [{ data: () => ({ id: 100, created_at: '2026-01-01T00:00:00.000Z', user_id: 'test-user-uid' }) }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [
            { data: () => member1 },
            { data: () => member2 }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const list = await getAllMembers('test-user-uid');
      expect(list).toHaveLength(2);
      expect(list.map((m) => m.recognition_code)).toEqual(['CCRL-01', 'CCRL-02']);
    });

    it('serves warm batches and members from session cache and syncs mutations via write-through', async () => {
      const existingBatch = {
        id: 501,
        comment: 'Lote Inicial',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-08-01T00:00:00.000Z',
        user_id: 'test-user-uid'
      };
      const existingMember = {
        ...mockMember,
        batch_id: 501,
        user_id: 'test-user-uid'
      };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          forEach: (cb: (doc: { data: () => unknown }) => void) => cb({ data: () => existingBatch })
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [{ data: () => existingMember }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const batches1 = await getAllBatches('test-user-uid');
      const members1 = await getAllMembers('test-user-uid');
      expect(batches1).toHaveLength(1);
      expect(members1).toHaveLength(1);
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);

      // Subsequent reads hit warm session cache with 0 Firestore calls
      const batches2 = await getAllBatches('test-user-uid');
      const members2 = await getAllMembers('test-user-uid');
      const byId = await getBatchById(501);
      const batchMembers = await getMembersByBatchId(501);
      expect(batches2).toHaveLength(1);
      expect(members2).toHaveLength(1);
      expect(byId?.id).toBe(501);
      expect(batchMembers).toHaveLength(1);
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
      expect(firestore.getDoc).not.toHaveBeenCalled();

      // Atomic createBatchWithMembers commits in 1 WriteBatch and updates warm caches
      const setMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        delete: vi.fn(),
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      const { batch: createdBatch, members: createdMembers } = await createBatchWithMembers(
        {
          comment: 'Lote Atómico',
          region_id: 1,
          district_id: 10,
          group_id: 100,
          recognition_type: 'sct-wood-badge'
        },
        [{ ...mockMember, identity: 'V-88888888', recognition_code: 'REC-NEW01' }],
        'test-user-uid'
      );

      expect(commitMock).toHaveBeenCalledTimes(1);
      expect(setMock).toHaveBeenCalledTimes(2);
      expect(createdMembers[0].batch_id).toBe(createdBatch.id);

      const updatedBatches = await getAllBatches('test-user-uid');
      const updatedMembers = await getMembersByBatchId(createdBatch.id);
      expect(updatedBatches.map((b) => b.id)).toContain(createdBatch.id);
      expect(updatedMembers).toHaveLength(1);
      expect(updatedMembers[0].identity).toBe('V-88888888');
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
    });

    it('hydrates batches, members, and legacy doc IDs from persistent cache across simulated F5 with 0 Firestore reads', async () => {
      const adapter = createInMemoryPersistentAdapter();
      setPersistentCacheAdapterForTests(adapter);

      const batchRecord = {
        id: 801,
        comment: 'Lote Persistente',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-11-24T00:00:00.000Z',
        user_id: 'test-user-uid'
      };
      const legacyMember = {
        ...mockMember,
        identity: '88888881',
        batch_id: 801,
        user_id: 'test-user-uid'
      };

      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          forEach: (cb: (doc: { data: () => unknown }) => void) => cb({ data: () => batchRecord })
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [{ id: 'LEGACY_F5_DOC_88888881', data: () => legacyMember }]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      await getAllBatches('test-user-uid');
      await getAllMembers('test-user-uid');
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);

      // Simulate full browser reload (F5): wipe RAM session caches while persistent IndexedDB remains intact
      clearAllSessionCaches();

      const reloadedBatches = await getAllBatches('test-user-uid');
      const reloadedMembers = await getAllMembers('test-user-uid');
      const reloadedBatchById = await getBatchById(801);
      const reloadedBatchMembers = await getMembersByBatchId(801);

      expect(reloadedBatches).toHaveLength(1);
      expect(reloadedMembers).toHaveLength(1);
      expect(reloadedBatchById?.id).toBe(801);
      expect(reloadedBatchMembers).toHaveLength(1);
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
      expect(firestore.getDoc).not.toHaveBeenCalled();

      // Verify legacyDocIds map survived F5 hydration
      const deleteMock = vi.fn();
      const updateMock = vi.fn();
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: vi.fn(),
        update: updateMock,
        delete: deleteMock,
        commit: vi.fn().mockResolvedValue(undefined)
      } as unknown as ReturnType<typeof firestore.writeBatch>);
      await deleteBatchMember(legacyMember, 'test-user-uid');
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'scout_members/LEGACY_F5_DOC_88888881' })
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/801' }),
        expect.objectContaining({ summary: expect.objectContaining({ member_count: 0 }) })
      );
    });

    it('seeds cold batch and member caches on createBatchWithMembers so immediate detail reads incur 0 Firestore reads', async () => {
      clearAllSessionCaches();
      const setMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: setMock,
        delete: vi.fn(),
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      const { batch } = await createBatchWithMembers(
        {
          comment: 'Lote Frío',
          region_id: 1,
          district_id: 10,
          group_id: 100,
          recognition_type: 'sct-wood-badge'
        },
        [{ ...mockMember, identity: 'V-77777777', recognition_code: 'REC-COLD1' }],
        'test-user-uid'
      );

      const loadedBatch = await getBatchById(batch.id);
      const loadedMembers = await getMembersByBatchId(batch.id);

      expect(loadedBatch?.id).toBe(batch.id);
      expect(loadedMembers).toHaveLength(1);
      expect(loadedMembers[0].identity).toBe('V-77777777');
      expect(firestore.getDoc).not.toHaveBeenCalled();
      expect(firestore.getDocs).not.toHaveBeenCalled();
    });

    it('caches cold getBatchById hits and null misses to avoid repeated single-doc reads', async () => {
      clearAllSessionCaches();
      vi.mocked(firestore.getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => ({ id: 910, comment: 'Cold Hit', user_id: 'test-user-uid' })
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>)
        .mockResolvedValueOnce({
          exists: () => false,
          data: () => null
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      expect((await getBatchById(910))?.comment).toBe('Cold Hit');
      expect((await getBatchById(910))?.comment).toBe('Cold Hit');
      expect(await getBatchById(911)).toBeNull();
      expect(await getBatchById(911)).toBeNull();
      expect(firestore.getDoc).toHaveBeenCalledTimes(2);
    });

    it('queries Firestore directly in deleteBatch so rare destructive deletes never orphan remote members', async () => {
      clearAllSessionCaches();
      const remoteMemberRef = { path: 'scout_members/920_V-66666666' };
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [{ id: '920_V-66666666', ref: remoteMemberRef }]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        set: vi.fn(),
        update: vi.fn(),
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);

      await deleteBatch(920, 'test-user-uid');
      expect(firestore.getDocs).toHaveBeenCalledTimes(1);
      expect(deleteMock).toHaveBeenCalledWith(remoteMemberRef);
      expect(deleteMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'batches/920' })
      );
      expect(commitMock).toHaveBeenCalledTimes(1);
    });

    it('deduplicates concurrent in-flight getMembersByBatchIds and getMembersByBatchId calls', async () => {
      clearAllSessionCaches();
      let resolveDocs!: (val: unknown) => void;
      vi.mocked(firestore.getDocs).mockImplementationOnce(
        () =>
          new Promise<unknown>((resolve) => {
            resolveDocs = resolve;
          }) as ReturnType<typeof firestore.getDocs>
      );

      const multiPromise = getMembersByBatchIds([930, 931], 'test-user-uid');
      const singlePromise = getMembersByBatchId(930, 'test-user-uid');

      await vi.waitFor(() => {
        expect(firestore.getDocs).toHaveBeenCalledTimes(1);
      });

      resolveDocs({
        docs: [
          {
            id: '930_V-55555555',
            data: () => ({ ...mockMember, identity: 'V-55555555', batch_id: 930, user_id: 'test-user-uid' })
          }
        ]
      });

      const [multi, byBatch] = await Promise.all([multiPromise, singlePromise]);
      expect(multi).toHaveLength(1);
      expect(byBatch).toHaveLength(1);
      expect(byBatch[0].identity).toBe('V-55555555');
      expect(firestore.getDocs).toHaveBeenCalledTimes(1);

      // Empty batch 931 was explicitly cached as [] -> 0 extra Firestore reads
      const emptyBatch = await getMembersByBatchId(931, 'test-user-uid');
      expect(emptyBatch).toEqual([]);
      expect(firestore.getDocs).toHaveBeenCalledTimes(1);
    });

    it('re-fetches only batches whose updated_at ETag advanced and chunks >30 missing IDs into groups of 30', async () => {
      const adapter = createInMemoryPersistentAdapter();
      setPersistentCacheAdapterForTests(adapter);
      clearAllSessionCaches();

      // Seed batches catalog with v1 timestamp
      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [
            { data: () => ({ id: 1001, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', user_id: 'etag-uid' }) },
            { data: () => ({ id: 1002, created_at: '2026-01-02T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z', user_id: 'etag-uid' }) }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [
            { id: '1001_V-1', data: () => ({ ...mockMember, identity: 'V-1', batch_id: 1001, user_id: 'etag-uid' }) },
            { id: '1002_V-2', data: () => ({ ...mockMember, identity: 'V-2', batch_id: 1002, user_id: 'etag-uid' }) }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      await getAllBatches('etag-uid');
      const initial = await getMembersByBatchIds([1001, 1002], 'etag-uid');
      expect(initial).toHaveLength(2);
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);

      // Simulate forceRefresh where batch 1002 updated_at advanced, batch 1001 unchanged
      vi.mocked(firestore.getDocs)
        .mockResolvedValueOnce({
          docs: [
            { data: () => ({ id: 1001, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', user_id: 'etag-uid' }) },
            { data: () => ({ id: 1002, created_at: '2026-01-02T00:00:00.000Z', updated_at: '2026-02-01T00:00:00.000Z', user_id: 'etag-uid' }) }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>)
        .mockResolvedValueOnce({
          docs: [
            { id: '1002_V-2', data: () => ({ ...mockMember, identity: 'V-2', first_names: 'Actualizado', batch_id: 1002, user_id: 'etag-uid' }) }
          ]
        } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      await getAllBatches('etag-uid', { forceRefresh: true });
      const refreshed = await getMembersByBatchIds([1001, 1002], 'etag-uid');
      expect(refreshed.find((m) => m.batch_id === 1002)?.first_names).toBe('Actualizado');
      // Only batch 1002 was re-queried (not 1001)
      expect(firestore.where).toHaveBeenLastCalledWith('batch_id', '==', 1002);

      // Verify 35 missing batch IDs split into 2 queries (30 + 5)
      const batchIds35 = Array.from({ length: 35 }, (_, idx) => 2000 + idx);
      vi.mocked(firestore.getDocs).mockResolvedValue({
        docs: []
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);
      const callsBefore = vi.mocked(firestore.getDocs).mock.calls.length;
      await getMembersByBatchIds(batchIds35, 'etag-uid');
      expect(vi.mocked(firestore.getDocs).mock.calls.length - callsBefore).toBe(2);
    });

    it('rejects saveBatchMemberUpdates spanning multiple distinct batch IDs', async () => {
      await expect(
        saveBatchMemberUpdates(
          [
            { next: { ...mockMember, batch_id: 100 } },
            { next: { ...mockMember, identity: 'V-2', batch_id: 200 } }
          ],
          'test-user-uid'
        )
      ).rejects.toThrow('único lote');
    });

    it('persists cold deep-link batch and member lookups (including null misses) across simulated F5', async () => {
      const adapter = createInMemoryPersistentAdapter();
      setPersistentCacheAdapterForTests(adapter);
      clearAllSessionCaches();

      const coldBatch = {
        id: 940,
        comment: 'Deep Link F5',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-11-24T00:00:00.000Z',
        user_id: 'test-user-uid'
      };
      const coldMember = {
        ...mockMember,
        identity: 'V-94000001',
        batch_id: 940,
        user_id: 'test-user-uid'
      };

      vi.mocked(firestore.getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => coldBatch
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>)
        .mockResolvedValueOnce({
          exists: () => false,
          data: () => null
        } as unknown as Awaited<ReturnType<typeof firestore.getDoc>>);

      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [{ id: '940_V-94000001', data: () => coldMember }]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      expect((await getBatchById(940))?.comment).toBe('Deep Link F5');
      expect(await getBatchById(941)).toBeNull();
      expect(await getMembersByBatchId(940)).toHaveLength(1);
      expect(firestore.getDoc).toHaveBeenCalledTimes(2);
      expect(firestore.getDocs).toHaveBeenCalledTimes(1);

      // Simulate F5 without ever loading getAllBatches/getAllMembers
      clearAllSessionCaches();

      expect((await getBatchById(940))?.comment).toBe('Deep Link F5');
      expect(await getBatchById(941)).toBeNull();
      expect(await getMembersByBatchId(940)).toHaveLength(1);
      expect(firestore.getDoc).toHaveBeenCalledTimes(2);
      expect(firestore.getDocs).toHaveBeenCalledTimes(1);

      // updateBatch resolves from persisted cache with 0 Firestore reads even when RAM is cold
      clearAllSessionCaches();
      vi.mocked(firestore.updateDoc).mockResolvedValueOnce();
      const updated = await updateBatch(940, {
        comment: 'Updated Cold',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge'
      });
      expect(updated.created_at).toBe('2026-11-24T00:00:00.000Z');
      expect(firestore.getDoc).toHaveBeenCalledTimes(2);

      // deleteBatch queries Firestore directly to avoid orphaning remote members
      clearAllSessionCaches();
      const deleteMock = vi.fn();
      const commitMock = vi.fn().mockResolvedValue(undefined);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce({
        delete: deleteMock,
        commit: commitMock
      } as unknown as ReturnType<typeof firestore.writeBatch>);
      const coldMemberRef = { path: 'scout_members/940_V-94000001' };
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({
        docs: [{ id: '940_V-94000001', ref: coldMemberRef }]
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      await deleteBatch(940, 'test-user-uid');
      expect(firestore.getDocs).toHaveBeenCalledTimes(2);
      expect(deleteMock).toHaveBeenCalledWith(coldMemberRef);
      expect(deleteMock).toHaveBeenCalledWith(expect.objectContaining({ path: 'batches/940' }));
    });
  });

  describe('Recognition and Export Helpers', () => {
    it('returns proper recognition names and badge styles', () => {
      expect(getRecognitionName('sct-wood-badge')).toBe('Insignia de Madera');
      expect(getRecognitionName(undefined)).toBe('-');
      expect(getRecognitionName('Desconocido')).toBe('Desconocido');

      const stylePlastic = getRecognitionBadgeStyle('Embajadores de la Marea de Plástico');
      expect(stylePlastic.bg).toBe('bg-sky-100');

      const styleEarth = getRecognitionBadgeStyle('Tribu de la Tierra');
      expect(styleEarth.bg).toBe('bg-[#e9e7db]');

      const styleNature = getRecognitionBadgeStyle('Campeones por la Naturaleza');
      expect(styleNature.bg).toBe('bg-[#fee2d8]');
      expect(styleNature.text).toBe('text-[#9a3412]');

      const styleSolar = getRecognitionBadgeStyle('Go Solar');
      expect(styleSolar.bg).toBe('bg-amber-100');

      const styleEmpty = getRecognitionBadgeStyle(undefined);
      expect(styleEmpty.bg).toBe('bg-gray-100');
    });

    it('exports members list to CSV', () => {
      const clickMock = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const appendMock = vi.spyOn(document.body, 'appendChild');
      const removeMock = vi.spyOn(HTMLAnchorElement.prototype, 'remove').mockImplementation(() => {});
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
      vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();

      exportMembersToCSV(
        { id: 101, region_id: 1, district_id: 1, group_id: 1, created_at: '2026-01-01' },
        [
          {
            identity: 'V-100',
            first_names: 'Ana',
            last_names: 'Silva',
            birth_date: '2000-01-01',
            member_type: 'young',
            status: 'active',
            batch_id: 101
          }
        ]
      );

      expect(clickMock).toHaveBeenCalled();
      expect(appendMock).toHaveBeenCalled();
      expect(removeMock).toHaveBeenCalled();

      clickMock.mockRestore();
      removeMock.mockRestore();
    });

    it('generates short unique alphanumeric recognition codes excluding ambiguous chars', () => {
      const code = generateRecognitionCode('TEST', 6);
      expect(code).toMatch(/^TEST-[A-Z2-9]{6}$/);
      expect(code).not.toMatch(/[0O1I]/);
    });

    it('assigns batch recognition codes correctly for auto and manual modes', () => {
      const members = [
        {
          identity: 'V-100',
          first_names: 'Ana',
          last_names: 'Silva',
          birth_date: '2000-01-01',
          member_type: 'young' as const,
          status: 'active' as const,
          batch_id: 101
        },
        {
          identity: 'V-200',
          first_names: 'Carlos',
          last_names: 'Perez',
          birth_date: '1995-01-01',
          member_type: 'adult' as const,
          status: 'pending' as const,
          batch_id: 101
        }
      ];

      const autoAssigned = assignBatchRecognitionCodes(members, 'auto');
      expect(autoAssigned[0].recognition_code).toMatch(/^REC-[A-Z2-9]{6}$/);
      expect(autoAssigned[1].recognition_code).toBe('');

      const manualAssigned = assignBatchRecognitionCodes(autoAssigned, 'manual');
      expect(manualAssigned[0].recognition_code).toBe('');
      expect(manualAssigned[1].recognition_code).toBe('');
    });
  });

  describe('Scraper Session & Cloud Functions', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_SCRAPER_API_URL', '');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('purges legacy chil_scraper_credentials from sessionStorage and localStorage', async () => {
      window.localStorage.setItem('chil_scraper_credentials', 'legacy-plaintext-entry');
      window.sessionStorage.setItem('chil_scraper_credentials', 'legacy-session-entry');

      const callableMock = vi.fn().mockResolvedValueOnce({
        data: {
          connected: false,
          status: 'none',
          impeesaEmail: null,
          updatedAt: null
        }
      });
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      const status = await getScraperSessionStatus();

      expect(status).toEqual({
        connected: false,
        status: 'none',
        impeesaEmail: null,
        updatedAt: null
      });
      expect(window.localStorage.getItem('chil_scraper_credentials')).toBeNull();
      expect(window.sessionStorage.getItem('chil_scraper_credentials')).toBeNull();
    });

    it('saveScraperSession calls saveScraperSession callable without storing in browser storage', async () => {
      const callableMock = vi.fn().mockResolvedValueOnce({
        data: {
          connected: true,
          status: 'active',
          impeesaEmail: 's@test.com',
          updatedAt: '2026-11-12T10:00:00.000Z'
        }
      });
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      const res = await saveScraperSession({ email: 's@test.com', password: 'pass' });

      expect(callableMock).toHaveBeenCalledWith({ email: 's@test.com', password: 'pass' });
      expect(res.connected).toBe(true);
      expect(window.sessionStorage.getItem('chil_scraper_credentials')).toBeNull();
      expect(window.localStorage.getItem('chil_scraper_credentials')).toBeNull();
    });

    it('clearScraperSession calls clearScraperSession callable', async () => {
      const callableMock = vi.fn().mockResolvedValueOnce({
        data: { connected: false, status: 'none', impeesaEmail: null, updatedAt: null }
      });
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      const res = await clearScraperSession();
      expect(callableMock).toHaveBeenCalledWith({});
      expect(res.status).toBe('none');
    });

    it('fetches member status via callable function and purges legacy storage', async () => {
      window.sessionStorage.setItem('chil_scraper_credentials', 'legacy');
      const callableMock = vi.fn().mockResolvedValueOnce({
        data: {
          nombre_completo: 'Carlos Test',
          status: 'Registro válido',
          telefono: '123',
          correo_electronico: 'c@t.com',
          fecha_nacimiento: '2000-01-01'
        }
      });
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      const res = await getMemberStatus('12345678');
      expect(res.nombre_completo).toBe('Carlos Test');
      expect(callableMock).toHaveBeenCalledWith({ cedula: '12345678' });
      expect(window.sessionStorage.getItem('chil_scraper_credentials')).toBeNull();
    });

    it('maps failed-precondition errors to ScraperSessionError', async () => {
      const callableMock = vi.fn().mockRejectedValueOnce({
        code: 'functions/failed-precondition',
        message: 'Tu sesión de Impeesa expiró.',
        details: { reason: 'SCRAPER_SESSION_EXPIRED' }
      });
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      try {
        await getMemberStatus('12345678');
        expect.fail('Should throw');
      } catch (err) {
        expect(isScraperSessionError(err)).toBe(true);
        if (isScraperSessionError(err)) {
          expect(err.reason).toBe('SCRAPER_SESSION_EXPIRED');
        }
      }
    });

    it('handles getMemberStatus not registered error', async () => {
      const callableMock = vi.fn().mockRejectedValueOnce(new Error('No registrado'));
      vi.mocked(functionsSdk.httpsCallable).mockReturnValueOnce(
        callableMock as unknown as ReturnType<typeof functionsSdk.httpsCallable>
      );

      await expect(getMemberStatus('99999999')).rejects.toThrow('No registrado');
      purgeLegacyScraperStorage();
    });
  });
});
