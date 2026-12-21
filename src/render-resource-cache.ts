export type RenderResourceKind = "texture" | "geometry" | "combination";

export type RenderCacheStats = {
  memoryEntries: number;
  memoryBytes: number;
  hits: number;
  misses: number;
  persistentAvailable: boolean;
  lastError: string | null;
  persistentEntries: number;
  persistentBytes: number;
  combinations: number;
  pendingWrites: number;
  pendingPreparations: number;
  preparationDrops: number;
  lastPreparationMs: number;
  memoryBudgetBytes: number;
  persistentBudgetBytes: number;
  generation: number;
};

export type RenderResourceCacheOptions = {
  dbName?: string;
  memoryBudgetBytes?: number;
  persistentBudgetBytes?: number;
  maxPreparationQueue?: number;
  maxWriteQueue?: number;
  /** Pass null to keep a test instance memory-only without opening browser IDB. */
  indexedDB?: IDBFactory | null;
};

export type RenderResourceCache = {
  getRenderResource<T>(key: string): T | undefined;
  putRenderResource(key: string, kind: RenderResourceKind, value: unknown, bytes: number): void;
  hydrateRenderResources(prefix: string): Promise<void>;
  rememberRenderCombination(key: string, settings: unknown): void;
  getRenderCacheStats(): RenderCacheStats;
  registerRenderCacheClear(listener: () => void): () => void;
  clearRenderCache(): Promise<{ entries: number; bytes: number }>;
  scheduleRenderPreparation(key: string, work: () => void): () => void;
  dispose(): Promise<void>;
};

type MemoryEntry = { key: string; kind: RenderResourceKind; value: unknown; bytes: number; lastUsed: number };
type MetadataEntry = { key: string; kind: RenderResourceKind; bytes: number; lastUsed: number };
type PayloadEntry = { key: string; value: unknown };
type WriteOperation =
  | { type: "put"; key: string; kind: RenderResourceKind; value: unknown; bytes: number; lastUsed: number; generation: number }
  | { type: "touch"; key: string; lastUsed: number; generation: number }
  | { type: "delete"; key: string; generation: number };
type PreparationTask = { key: string; generation: number; work: () => void; minimumIdleMs: () => number };
type IdleDeadlineLike = { didTimeout: boolean; timeRemaining(): number };
type IdleHost = typeof globalThis & {
  requestIdleCallback?: (callback: (deadline: IdleDeadlineLike) => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

const DEFAULT_DATABASE = "rhine-render-resources-v1";
const DEFAULT_MEMORY_BUDGET = 128 * 1024 * 1024;
const DEFAULT_PERSISTENT_BUDGET = 256 * 1024 * 1024;
const DEFAULT_PREPARATION_QUEUE = 64;
const DEFAULT_WRITE_QUEUE = 512;
const PAYLOADS_STORE = "payloads";
const METADATA_STORE = "metadata";
const WRITE_TASK_PREFIX = "__render-resource-cache-write:";

/**
 * Resource payloads are immutable, structured-clone-compatible CPU data.
 * Three.js WebGL handles belong to a renderer and should not be stored here.
 * getRenderResource() returns the stored object directly; callers must not mutate it.
 */
export function createRenderResourceCache(options: RenderResourceCacheOptions = {}): RenderResourceCache {
  const dbName = options.dbName ?? DEFAULT_DATABASE;
  const memoryBudgetBytes = finiteBudget(options.memoryBudgetBytes, DEFAULT_MEMORY_BUDGET);
  const persistentBudgetBytes = finiteBudget(options.persistentBudgetBytes, DEFAULT_PERSISTENT_BUDGET);
  const maxPreparationQueue = positiveLimit(options.maxPreparationQueue, DEFAULT_PREPARATION_QUEUE);
  const maxWriteQueue = positiveLimit(options.maxWriteQueue, DEFAULT_WRITE_QUEUE);

  const memory = new Map<string, MemoryEntry>();
  const persistentMetadata = new Map<string, MetadataEntry>();
  const persistedKeys = new Set<string>();
  const operations = new Map<string, WriteOperation>();
  const preparations = new Map<string, PreparationTask>();
  const runningPreparations = new Set<string>();
  const activeTransactions = new Map<IDBTransaction, Promise<void>>();
  const clearListeners = new Set<() => void>();
  let memoryBytes = 0;
  let hits = 0;
  let misses = 0;
  let preparationDrops = 0;
  let lastPreparationMs = 0;
  let persistentAvailable = false;
  let persistentDisabled = false;
  let idbFactoryResolved = options.indexedDB !== undefined;
  let idbFactory: IDBFactory | null = options.indexedDB ?? null;
  let disposed = false;
  let lastError: string | null = null;
  let generation = 0;
  let clock = Date.now();
  let database: IDBDatabase | undefined;
  let databasePromise: Promise<IDBDatabase | undefined> | undefined;
  let writeInFlight = false;
  let idleHandle: number | undefined;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  function nextTime(): number {
    clock = Math.max(Date.now(), clock + 1);
    return clock;
  }

  function trackTransaction(transaction: IDBTransaction): void {
    let settle: () => void = () => {};
    const done = new Promise<void>(resolve => { settle = resolve; });
    activeTransactions.set(transaction, done);
    const finished = () => {
      if (!activeTransactions.delete(transaction)) return;
      settle();
    };
    transaction.addEventListener("complete", finished, { once: true });
    transaction.addEventListener("abort", finished, { once: true });
  }

  function setLastError(error: unknown, disablePersistence = false): void {
    lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    if (disablePersistence) {
      persistentDisabled = true;
      persistentAvailable = false;
    }
  }

  function getIDBFactory(): IDBFactory | null {
    if (idbFactoryResolved) return idbFactory;
    idbFactoryResolved = true;
    try {
      idbFactory = typeof globalThis.indexedDB === "undefined" ? null : globalThis.indexedDB;
    } catch (error) {
      idbFactory = null;
      setLastError(error);
    }
    if (!idbFactory) lastError ??= "IndexedDB unavailable; using memory cache only.";
    return idbFactory;
  }

  function normalizeBytes(bytes: number): number {
    if (!Number.isFinite(bytes) || bytes < 0) throw new RangeError("Render-cache byte size must be finite and non-negative.");
    return Math.max(1, Math.floor(bytes));
  }

  function touchMemory(key: string): MemoryEntry | undefined {
    const entry = memory.get(key);
    if (!entry) return undefined;
    memory.delete(key);
    entry.lastUsed = nextTime();
    memory.set(key, entry);
    return entry;
  }

  function storeMemory(entry: MemoryEntry): boolean {
    const previous = memory.get(entry.key);
    if (previous) {
      memory.delete(entry.key);
      memoryBytes -= previous.bytes;
    }
    if (entry.bytes > memoryBudgetBytes) return false;
    while (memory.size > 0 && memoryBytes + entry.bytes > memoryBudgetBytes) {
      const oldestKey = memory.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = memory.get(oldestKey)!;
      memory.delete(oldestKey);
      memoryBytes -= oldest.bytes;
    }
    memory.delete(entry.key);
    memory.set(entry.key, entry);
    memoryBytes += entry.bytes;
    return true;
  }

  function openDatabase(): Promise<IDBDatabase | undefined> {
    if (disposed) return Promise.resolve(undefined);
    if (database) return Promise.resolve(database);
    if (databasePromise) return databasePromise;
    const factory = getIDBFactory();
    if (!factory || persistentDisabled) {
      persistentAvailable = false;
      if (!factory) lastError ??= "IndexedDB unavailable; using memory cache only.";
      return Promise.resolve(undefined);
    }

    let resolveOpen: ((value: IDBDatabase | undefined) => void) | undefined;
    const promise = new Promise<IDBDatabase | undefined>(resolve => { resolveOpen = resolve; });
    databasePromise = promise;
    try {
      const request = factory.open(dbName, 1);
      let settled = false;
      const resolveOnce = (value: IDBDatabase | undefined) => {
        if (settled) return;
        settled = true;
        resolveOpen?.(value);
      };
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PAYLOADS_STORE)) db.createObjectStore(PAYLOADS_STORE, { keyPath: "key" });
        if (!db.objectStoreNames.contains(METADATA_STORE)) db.createObjectStore(METADATA_STORE, { keyPath: "key" });
      };
      request.onsuccess = () => {
        const opened = request.result;
        if (disposed) {
          opened.close();
          if (databasePromise === promise) databasePromise = undefined;
          resolveOnce(undefined);
          return;
        }
        database = opened;
        persistentAvailable = true;
        persistentDisabled = false;
        lastError = null;
        opened.onversionchange = () => {
          opened.close();
          if (database === opened) database = undefined;
          databasePromise = undefined;
          persistentAvailable = false;
          setLastError("Render-cache database version changed in another context.");
        };
        resolveOnce(opened);
      };
      request.onerror = () => {
        setLastError(request.error ?? new Error("IndexedDB open failed."), true);
        if (databasePromise === promise) databasePromise = undefined;
        resolveOnce(undefined);
      };
      request.onblocked = () => {
        setLastError(new Error("IndexedDB open was blocked."));
        persistentAvailable = false;
        if (databasePromise === promise) databasePromise = undefined;
        resolveOnce(undefined);
      };
    } catch (error) {
      setLastError(error, true);
      if (databasePromise === promise) databasePromise = undefined;
      resolveOpen?.(undefined);
    }
    return promise;
  }

  function cancelScheduledCallback(): void {
    const idle = globalThis as IdleHost;
    if (idleHandle !== undefined) idle.cancelIdleCallback?.(idleHandle);
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    idleHandle = undefined;
    timeoutHandle = undefined;
  }

  function runOnePreparation(): void {
    const next = preparations.entries().next();
    if (next.done) return;
    const [key, task] = next.value;
    preparations.delete(key);
    if (task.generation !== generation) {
      schedulePreparationPump();
      return;
    }
    runningPreparations.add(key);
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const result = (task.work as () => unknown)();
      if (result && typeof (result as { then?: unknown }).then === "function")
        void Promise.resolve(result).catch(error => setLastError(error));
    } catch (error) {
      setLastError(error);
    } finally {
      const ended = typeof performance !== "undefined" ? performance.now() : Date.now();
      lastPreparationMs = Math.max(0, ended - started);
      runningPreparations.delete(key);
      schedulePreparationPump();
      scheduleNextWrite();
    }
  }

  function schedulePreparationPump(): void {
    if (idleHandle !== undefined || timeoutHandle !== undefined || preparations.size === 0) return;
    const idle = globalThis as IdleHost;
    if (typeof idle.requestIdleCallback === "function") {
      idleHandle = idle.requestIdleCallback(deadline => {
        idleHandle = undefined;
        const next = preparations.values().next().value as PreparationTask | undefined;
        const requiredIdleMs = next?.minimumIdleMs() ?? 2;
        if (deadline.timeRemaining() < requiredIdleMs) {
          schedulePreparationPump();
          return;
        }
        runOnePreparation();
      }, { timeout: 1000 });
    } else {
      const next = preparations.values().next().value as PreparationTask | undefined;
      const delay = Math.min(200, Math.max(0, (next?.minimumIdleMs() ?? 2) * 4));
      timeoutHandle = setTimeout(() => {
        timeoutHandle = undefined;
        runOnePreparation();
      }, delay);
    }
  }

  function enqueuePreparation(key: string, work: () => void, minimumIdleMs: () => number): () => void {
    if (disposed) return () => {};
    if (!key || typeof work !== "function") return () => {};
    if (preparations.has(key) || runningPreparations.has(key)) return () => {};
    if (preparations.size >= maxPreparationQueue) {
      preparationDrops += 1;
      return () => {};
    }
    const task: PreparationTask = { key, generation, work, minimumIdleMs };
    preparations.set(key, task);
    schedulePreparationPump();
    return () => {
      if (preparations.get(key) !== task) return;
      preparations.delete(key);
      if (preparations.size === 0) cancelScheduledCallback();
    };
  }

  function scheduleRenderPreparation(key: string, work: () => void): () => void {
    return enqueuePreparation(key, work, () => 2);
  }

  function queueOperation(operation: WriteOperation): void {
    if (disposed || !getIDBFactory() || persistentDisabled) return;
    const existing = operations.get(operation.key);
    if (existing?.type === "put" && operation.type === "touch") {
      existing.lastUsed = operation.lastUsed;
      return;
    }
    if (existing) operations.delete(operation.key);
    if (!existing && operations.size >= maxWriteQueue) {
      const oldest = operations.keys().next().value as string | undefined;
      if (oldest !== undefined) operations.delete(oldest);
      setLastError(new Error("Render-cache persistence queue is full; an older write was dropped."));
    }
    operations.set(operation.key, operation);
    scheduleNextWrite();
  }

  function queueTouch(key: string): void {
    if (!persistedKeys.has(key)) return;
    queueOperation({ type: "touch", key, lastUsed: nextTime(), generation });
  }

  function scheduleNextWrite(): void {
    if (writeInFlight || operations.size === 0) return;
    const key = operations.keys().next().value as string | undefined;
    if (key === undefined) return;
    enqueuePreparation(`${WRITE_TASK_PREFIX}${key}`, () => {
      if (writeInFlight) return;
      const operation = operations.get(key);
      if (!operation) return;
      operations.delete(key);
      if (operation.generation !== generation) {
        scheduleNextWrite();
        return;
      }
      writeInFlight = true;
      void persistOperation(operation).then(() => {
        writeInFlight = false;
        scheduleNextWrite();
      }, error => {
        setLastError(error, isQuotaError(error));
        writeInFlight = false;
        scheduleNextWrite();
      });
    }, () => {
      const operation = operations.get(key);
      if (!operation || operation.type !== "put" || operation.bytes <= 2 * 1024 * 1024) return 2;
      // Estimate structured-clone cost and wait for a matching idle window.
      return Math.min(50, 4 + Math.ceil((operation.bytes - 2 * 1024 * 1024) / (1024 * 1024)) * 2);
    });
  }

  function persistOperation(operation: WriteOperation): Promise<void> {
    return openDatabase().then(db => {
      if (!db || operation.generation !== generation || persistentDisabled) return;
      if (operation.type === "touch") return persistTouch(db, operation);
      if (operation.type === "delete") return persistDelete(db, operation);
      return persistPut(db, operation);
    });
  }

  function persistTouch(db: IDBDatabase, operation: Extract<WriteOperation, { type: "touch" }>): Promise<void> {
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      let updated: MetadataEntry | undefined;
      try {
        transaction = db.transaction([METADATA_STORE], "readwrite");
        trackTransaction(transaction);
        const store = transaction.objectStore(METADATA_STORE);
        const request = store.get(operation.key);
        request.onsuccess = () => {
          if (operation.generation !== generation) { transaction.abort(); return; }
          const value = request.result as MetadataEntry | undefined;
          if (!value) return;
          updated = { ...value, lastUsed: operation.lastUsed };
          store.put(updated);
        };
        transaction.oncomplete = () => {
          if (updated && operation.generation === generation) {
            persistentMetadata.set(operation.key, updated);
            persistedKeys.add(operation.key);
          }
          resolve();
        };
        transaction.onabort = () => operation.generation === generation
          ? reject(transaction.error ?? new Error("Render-cache touch was aborted.")) : resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Render-cache touch failed."));
      } catch (error) { reject(error); }
    });
  }

  function persistDelete(db: IDBDatabase, operation: Extract<WriteOperation, { type: "delete" }>): Promise<void> {
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction([PAYLOADS_STORE, METADATA_STORE], "readwrite");
        trackTransaction(transaction);
        transaction.objectStore(PAYLOADS_STORE).delete(operation.key);
        transaction.objectStore(METADATA_STORE).delete(operation.key);
        transaction.oncomplete = () => {
          if (operation.generation === generation) {
            persistentMetadata.delete(operation.key);
            persistedKeys.delete(operation.key);
            updatePersistentStats();
          }
          resolve();
        };
        transaction.onabort = () => operation.generation === generation
          ? reject(transaction.error ?? new Error("Render-cache delete was aborted.")) : resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Render-cache delete failed."));
      } catch (error) { reject(error); }
    });
  }

  function persistPut(db: IDBDatabase, operation: Extract<WriteOperation, { type: "put" }>): Promise<void> {
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      let metadataAfter: Map<string, MetadataEntry> | undefined;
      try {
        transaction = db.transaction([PAYLOADS_STORE, METADATA_STORE], "readwrite");
        trackTransaction(transaction);
        const payloads = transaction.objectStore(PAYLOADS_STORE);
        const metadata = transaction.objectStore(METADATA_STORE);
        const request = metadata.getAll();
        request.onsuccess = () => {
          if (operation.generation !== generation) { transaction.abort(); return; }
          try {
            const entries = request.result as MetadataEntry[];
            const next = new Map(entries.map(entry => [entry.key, entry] as const));
            const existing = next.get(operation.key);
            if (existing) {
              next.delete(operation.key);
              payloads.delete(operation.key);
              metadata.delete(operation.key);
            }

            if (operation.bytes <= persistentBudgetBytes) {
              const currentBytes = [...next.values()].reduce((sum, entry) => sum + entry.bytes, 0);
              let projectedBytes = currentBytes + operation.bytes;
              const oldest = [...next.values()].sort((a, b) => a.lastUsed - b.lastUsed);
              for (const entry of oldest) {
                if (projectedBytes <= persistentBudgetBytes) break;
                next.delete(entry.key);
                payloads.delete(entry.key);
                metadata.delete(entry.key);
                projectedBytes -= entry.bytes;
              }
              const nextEntry: MetadataEntry = { key: operation.key, kind: operation.kind,
                bytes: operation.bytes, lastUsed: operation.lastUsed };
              payloads.put({ key: operation.key, value: operation.value } satisfies PayloadEntry);
              metadata.put(nextEntry);
              next.set(operation.key, nextEntry);
            }
            metadataAfter = next;
          } catch (error) {
            try { transaction.abort(); } catch { /* already inactive */ }
            reject(error);
          }
        };
        transaction.oncomplete = () => {
          if (metadataAfter && operation.generation === generation) {
            persistentMetadata.clear();
            persistedKeys.clear();
            for (const [key, entry] of metadataAfter) {
              persistentMetadata.set(key, entry);
              persistedKeys.add(key);
            }
            updatePersistentStats();
            persistentAvailable = true;
            lastError = null;
          }
          resolve();
        };
        transaction.onabort = () => operation.generation === generation
          ? reject(transaction.error ?? new Error("Render-cache write was aborted.")) : resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Render-cache write failed."));
      } catch (error) { reject(error); }
    });
  }

  function updatePersistentStats(): void {
    persistentEntries = persistentMetadata.size;
    persistentBytes = [...persistentMetadata.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  }

  let persistentEntries = 0;
  let persistentBytes = 0;

  function isQuotaError(error: unknown): boolean {
    return typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "QuotaExceededError";
  }

  function getRenderResource<T>(key: string): T | undefined {
    if (disposed) { misses += 1; return undefined; }
    const entry = touchMemory(key);
    if (!entry) {
      misses += 1;
      return undefined;
    }
    hits += 1;
    queueTouch(key);
    return entry.value as T;
  }

  function putRenderResource(key: string, kind: RenderResourceKind, value: unknown, bytes: number): void {
    if (disposed) return;
    if (typeof key !== "string" || key.length === 0) throw new TypeError("Render-resource keys must be non-empty strings.");
    const size = normalizeBytes(bytes);
    const lastUsed = nextTime();
    storeMemory({ key, kind, value, bytes: size, lastUsed });
    if (size > persistentBudgetBytes)
      queueOperation({ type: "delete", key, generation });
    else
      queueOperation({ type: "put", key, kind, value, bytes: size, lastUsed, generation });
  }

  function estimateBytes(value: unknown): number {
    try {
      const json = JSON.stringify(value);
      return normalizeBytes(json === undefined ? 1 : new TextEncoder().encode(json).byteLength);
    } catch {
      return 1024;
    }
  }

  function rememberRenderCombination(key: string, settings: unknown): void {
    putRenderResource(key, "combination", settings, estimateBytes(settings));
  }

  async function hydrateRenderResources(prefix: string): Promise<void> {
    if (disposed) return;
    const expectedGeneration = generation;
    const db = await openDatabase();
    if (!db || expectedGeneration !== generation || persistentDisabled) return;
    await new Promise<void>(resolve => {
      let transaction: IDBTransaction;
      let metadataAfter: Map<string, MetadataEntry> | undefined;
      try {
        transaction = db.transaction([PAYLOADS_STORE, METADATA_STORE], "readwrite");
        trackTransaction(transaction);
        const metadata = transaction.objectStore(METADATA_STORE);
        const payloads = transaction.objectStore(PAYLOADS_STORE);
        const request = metadata.getAll();
        request.onsuccess = () => {
          if (expectedGeneration !== generation) { transaction.abort(); return; }
          const all = request.result as MetadataEntry[];
          const nextMetadata = new Map(all.map(entry => [entry.key, entry] as const));
          metadataAfter = nextMetadata;
          // Insert least-recently-used entries first so the newest hydrated values
          // remain at the MRU end of the in-memory Map if the budget is reached.
          const matches = all.filter(entry => entry.key.startsWith(prefix)).sort((a, b) => a.lastUsed - b.lastUsed);
          for (const entry of matches) {
            if (memory.has(entry.key) || operations.get(entry.key)?.type === "put") continue;
            const payloadRequest = payloads.get(entry.key);
            payloadRequest.onsuccess = () => {
              if (expectedGeneration !== generation) { try { transaction.abort(); } catch { /* already inactive */ } return; }
              if (memory.has(entry.key) || operations.get(entry.key)?.type === "put") return;
              const payload = payloadRequest.result as PayloadEntry | undefined;
              if (!payload) {
                metadata.delete(entry.key);
                nextMetadata.delete(entry.key);
                return;
              }
              const lastUsed = nextTime();
              const updated = { ...entry, lastUsed };
              if (storeMemory({ key: entry.key, kind: entry.kind, value: payload.value, bytes: entry.bytes, lastUsed })) {
                metadata.put(updated);
                nextMetadata.set(entry.key, updated);
              }
            };
          }
        };
        transaction.oncomplete = () => {
          if (metadataAfter && expectedGeneration === generation) {
            persistentMetadata.clear();
            persistedKeys.clear();
            for (const [key, entry] of metadataAfter) {
              persistentMetadata.set(key, entry);
              persistedKeys.add(key);
            }
            updatePersistentStats();
          }
          resolve();
        };
        transaction.onabort = () => {
          if (expectedGeneration === generation) setLastError(transaction.error ?? new Error("Render-cache hydration was aborted."));
          resolve();
        };
        transaction.onerror = () => {
          if (expectedGeneration === generation)
            setLastError(transaction.error ?? new Error("Render-cache hydration failed."));
          resolve();
        };
      } catch (error) {
        setLastError(error);
        resolve();
      }
    });
  }

  function getRenderCacheStats(): RenderCacheStats {
    let combinations = 0;
    for (const entry of memory.values()) if (entry.kind === "combination") combinations += 1;
    return {
      memoryEntries: memory.size,
      memoryBytes,
      hits,
      misses,
      persistentAvailable,
      lastError,
      persistentEntries,
      persistentBytes,
      combinations,
      pendingWrites: operations.size + Number(writeInFlight),
      pendingPreparations: preparations.size,
      preparationDrops,
      lastPreparationMs,
      memoryBudgetBytes,
      persistentBudgetBytes,
      generation,
    };
  }

  function registerRenderCacheClear(listener: () => void): () => void {
    if (disposed) return () => {};
    clearListeners.add(listener);
    return () => clearListeners.delete(listener);
  }

  function notifyClearListeners(): void {
    for (const listener of clearListeners) {
      try { listener(); } catch (error) { setLastError(error); }
    }
  }

  async function clearRenderCache(): Promise<{ entries: number; bytes: number }> {
    if (disposed) return { entries: 0, bytes: 0 };
    const memoryEntryCount = memory.size;
    const memoryByteCount = memoryBytes;
    generation += 1;
    memory.clear();
    memoryBytes = 0;
    operations.clear();
    preparations.clear();
    cancelScheduledCallback();

    if (!getIDBFactory()) {
      notifyClearListeners();
      return { entries: memoryEntryCount, bytes: memoryByteCount };
    }
    if (!database) persistentDisabled = false;
    const db = await openDatabase();
    if (!db) {
      const error = new Error(lastError ?? "Could not open the render-cache database for clearing.");
      notifyClearListeners();
      setLastError(error, true);
      throw error;
    }
    persistentDisabled = false;
    const expectedGeneration = generation;
    try {
      const cleared = await new Promise<{ entries: number; bytes: number }>((resolve, reject) => {
        let transaction: IDBTransaction;
        let totals = { entries: 0, bytes: 0 };
        try {
          transaction = db.transaction([PAYLOADS_STORE, METADATA_STORE], "readwrite");
          trackTransaction(transaction);
          const metadata = transaction.objectStore(METADATA_STORE);
          const request = metadata.getAll();
          request.onsuccess = () => {
            if (expectedGeneration !== generation) { transaction.abort(); return; }
            const entries = request.result as MetadataEntry[];
            totals = { entries: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) };
            transaction.objectStore(PAYLOADS_STORE).clear();
            metadata.clear();
          };
          transaction.oncomplete = () => expectedGeneration === generation
            ? resolve(totals) : resolve({ entries: 0, bytes: 0 });
          transaction.onabort = () => reject(transaction.error ?? new Error("Render-cache database clear was aborted."));
          transaction.onerror = () => reject(transaction.error ?? new Error("Render-cache database clear failed."));
        } catch (error) { reject(error); }
      });
      persistentMetadata.clear();
      persistedKeys.clear();
      updatePersistentStats();
      persistentAvailable = true;
      persistentDisabled = false;
      lastError = null;
      notifyClearListeners();
      return { entries: memoryEntryCount + cleared.entries, bytes: memoryByteCount + cleared.bytes };
    } catch (error) {
      notifyClearListeners();
      setLastError(error, true);
      throw error;
    }
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    generation += 1;
    memory.clear();
    memoryBytes = 0;
    persistentMetadata.clear();
    persistedKeys.clear();
    persistentEntries = 0;
    persistentBytes = 0;
    operations.clear();
    preparations.clear();
    runningPreparations.clear();
    clearListeners.clear();
    cancelScheduledCallback();

    const opening = databasePromise;
    const active = [...activeTransactions.entries()];
    for (const [transaction] of active) {
      try { transaction.abort(); } catch { /* already complete or inactive */ }
    }
    database?.close();
    database = undefined;
    if (opening) await opening;
    if (active.length) await Promise.all(active.map(([, done]) => done));
    databasePromise = undefined;
    persistentAvailable = false;
    writeInFlight = false;
  }

  function scheduleRenderPreparationPublic(key: string, work: () => void): () => void {
    return scheduleRenderPreparation(key, work);
  }

  return {
    getRenderResource,
    putRenderResource,
    hydrateRenderResources,
    rememberRenderCombination,
    getRenderCacheStats,
    registerRenderCacheClear,
    clearRenderCache,
    scheduleRenderPreparation: scheduleRenderPreparationPublic,
    dispose,
  };
}

function finiteBudget(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value!)) : fallback;
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value!)) : fallback;
}

const defaultRenderResourceCache = createRenderResourceCache();

export function getRenderResource<T>(key: string): T | undefined {
  return defaultRenderResourceCache.getRenderResource<T>(key);
}

export function putRenderResource(key: string, kind: RenderResourceKind, value: unknown, bytes: number): void {
  defaultRenderResourceCache.putRenderResource(key, kind, value, bytes);
}

export function hydrateRenderResources(prefix: string): Promise<void> {
  return defaultRenderResourceCache.hydrateRenderResources(prefix);
}

export function rememberRenderCombination(key: string, settings: unknown): void {
  defaultRenderResourceCache.rememberRenderCombination(key, settings);
}

export function getRenderCacheStats(): RenderCacheStats {
  return defaultRenderResourceCache.getRenderCacheStats();
}

export function registerRenderCacheClear(listener: () => void): () => void {
  return defaultRenderResourceCache.registerRenderCacheClear(listener);
}

export function clearRenderCache(): Promise<{ entries: number; bytes: number }> {
  return defaultRenderResourceCache.clearRenderCache();
}

export function scheduleRenderPreparation(key: string, work: () => void): () => void {
  return defaultRenderResourceCache.scheduleRenderPreparation(key, work);
}
