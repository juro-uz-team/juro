// Provider-independent compatibility contracts for existing application storage call sites.
interface PlatformRuntimeBindings {
  ASSETS: Fetcher;
	BUCKET: ObjectStore;
	QUARANTINE_BUCKET: ObjectStore;
	DB: import("./lib/storage/database").SqlDatabase;
	LEX_UZ_INDEX: VectorIndex;
	ADVICE_UZ_INDEX: VectorIndex;
	USER_DOCUMENTS_INDEX: VectorIndex;
	PLATFORM_ANALYTICS: MetricsSink;
	DOCUMENT_ANALYSIS_QUEUE: Queue;
	DOCUMENT_ANALYSIS_DLQ: Queue;
	OCR_PROCESSING_QUEUE: Queue;
	OCR_PROCESSING_DLQ: Queue;
	DOCUMENT_EXPORT_QUEUE: Queue;
	DOCUMENT_EXPORT_DLQ?: Queue;
	EMAIL_NOTIFICATIONS_QUEUE: Queue;
	LEGAL_SOURCES_SYNC_QUEUE: Queue;
	DATA_RETENTION_CLEANUP_QUEUE: Queue;
	NOTIFICATIONS_QUEUE: Queue;
	MALWARE_SCAN_QUEUE?: Queue;
	MALWARE_SCAN_DLQ?: Queue;
	STAGING_QUEUE_HEALTH_PROBE_QUEUE?: Queue;
	WORKER_VERSION?: WorkerVersionMetadata;
	APP_ENV: "development" | "staging" | "production";
	LEGAL_RETRIEVAL_ENVIRONMENT: string;
	ASYNC_RUNTIME_ENABLED: string;
	CRON_ENABLED: string;
	ACCOUNT_DELETION_PURGE_ENABLED: string;
	MALWARE_SCAN_ENABLED?: string;
	MALWARE_SCANNER_PROBE_ENABLED?: string;
	STAGING_DOCUMENT_ANALYSIS_PROBE_ENABLED?: string;
	GUEST_AI_ENABLED: string;
	STAGING_SYNTHETIC_PROBES_ENABLED: string;
	STAGING_LEGAL_EVALUATION_ENABLED?: string;
	STAGING_QUEUE_HEALTH_PROBE_ENABLED: string;
	PRODUCTION_SYNTHETIC_PROBES_ENABLED: string;
	PUBLIC_DOCUMENT_URL_IMPORT_ENABLED: string;
	PAYMENT_FOUNDATION_ENABLED: string;
	PAYMENT_SANDBOX_ENABLED: string;
	PAYMENT_PRODUCTION_APPROVED: string;
	PAYMENT_PRODUCTION_DEMO_ENABLED: string;
	LEGAL_LEX_INGESTION_ENABLED: string;
	LEGAL_LEX_METADATA_MONITOR_ENABLED: string;
	LEGAL_ADVICE_INGESTION_ENABLED: string;
	LEGAL_DIRECT_RETRIEVAL_ENABLED: string;
	LEGAL_CORPUS_USER_UPLOAD_AUTO_TRUST: string;
	LEGAL_ADVICE_SITEMAP_DISCOVERY_ENABLED: string;
	LEGAL_LEX_RSS_DISCOVERY_ENABLED: string;
	LEGAL_SOURCE_STAFF_API_ENABLED: string;
	LAWYER_PROFILE_DIRECTORY_ENABLED: string;
	IDENTITY_PROTECTION_MODE: string;
	JOB_SCHEMA_VERSION: string;
	EMBEDDING_MODEL: string;
	EMAIL_FROM: string;
	OPERATIONS_ALERT_EMAIL: string;
	STATUS_HOSTNAME: string;
	ADMIN_CONSOLE_ORIGIN?: string;
	OPENAI_CHAT_MODEL?: string;
	OPENAI_RETRIEVAL_MODEL?: string;
	OPENAI_DEEP_MODEL?: string;
	OPENAI_TRANSCRIPTION_MODEL: string;
	OPENAI_TTS_MODEL: string;
	ANTHROPIC_DOCUMENT_MODEL?: string;
	ANTHROPIC_FALLBACK_MODEL?: string;
	LEGAL_RETRIEVAL_SERVICE: Fetcher  | Fetcher ;
	MALWARE_SCANNER?: Fetcher  | Fetcher ;
	PRODUCTION_QUEUE_HEALTH_PROBE_QUEUE?: Queue;
	TURNSTILE_SITE_KEY?: string;
	PRODUCTION_QUEUE_HEALTH_PROBE_ENABLED?: string;
	ADMIN_CONSOLE?: Fetcher ;
}

interface Fetcher { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> }
interface QueueRetryOptions { delaySeconds?: number }
interface Queue<T = unknown> { metrics(): Promise<{backlogCount:number;backlogBytes:number;oldestMessageTimestamp?:Date}>; send(body: T, options?: {delaySeconds?:number;contentType?:string}): Promise<unknown>; sendBatch(messages: {body:T;delaySeconds?:number}[]): Promise<void> }
interface Message<T = unknown> {id:string; timestamp:Date; body:T; attempts:number; ack():void; retry(options?:QueueRetryOptions):void}
interface MessageBatch<T = unknown> {queue:string;messages:readonly Message<T>[];metadata?:{metrics:{backlogCount:number;backlogBytes:number;oldestMessageTimestamp?:Date}};ackAll():void;retryAll(options?:QueueRetryOptions):void}
interface ScheduledController {cron:string;scheduledTime:number;noRetry():void}
interface MetricsSink {
    writeDataPoint(event?: MetricDataPoint): void;
}
interface MetricDataPoint {
    indexes?: ((ArrayBuffer | string) | null)[];
    doubles?: number[];
    blobs?: ((ArrayBuffer | string) | null)[];
}
interface ObjectListOptions {
    limit?: number;
    prefix?: string;
    cursor?: string;
}
interface ObjectStore {
    head(key: string): Promise<StoredObject | null>;
    get(key: string, options: ObjectReadOptions & {
        onlyIf: ObjectConditions | Headers;
    }): Promise<StoredObjectBody | StoredObject | null>;
    get(key: string, options?: ObjectReadOptions): Promise<StoredObjectBody | null>;
    put(key: string, value: ObjectWriteValue, options: ObjectWriteOptions & {
        onlyIf: ObjectConditions | Headers;
    }): Promise<StoredObject | null>;
    put(key: string, value: ObjectWriteValue, options?: ObjectWriteOptions & { onlyIf?: undefined }): Promise<StoredObject>;
    delete(keys: string | string[]): Promise<void>;
    list(options?: ObjectListOptions): Promise<ObjectList>;
}
interface StoredObject {
    readonly key: string;
    readonly version: string;
    readonly size: number;
    readonly etag: string;
    readonly httpEtag: string;
    readonly checksums: ObjectChecksums;
    readonly uploaded: Date;
    readonly httpMetadata?: ObjectHttpMetadata;
    readonly customMetadata?: Record<string, string>;
    readonly range?: ObjectByteRange;
    writeHttpMetadata(headers: Headers): void;
}
interface StoredObjectBody extends StoredObject {
    get body(): ReadableStream;
    get bodyUsed(): boolean;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array>;
    text(): Promise<string>;
    json<T>(): Promise<T>;
    blob(): Promise<Blob>;
}
type ObjectByteRange = {
    offset: number;
    length?: number;
} | {
    offset?: number;
    length: number;
} | {
    suffix: number;
};
interface ObjectConditions {
    etagMatches?: string;
    etagDoesNotMatch?: string;
}
interface ObjectReadOptions {
    onlyIf?: (ObjectConditions | Headers);
    range?: ObjectByteRange;
}
interface ObjectWriteOptions {
    onlyIf?: (ObjectConditions | Headers);
    httpMetadata?: (ObjectHttpMetadata | Headers);
    customMetadata?: Record<string, string>;
    sha256?: ArrayBuffer | string;
}
type ObjectWriteValue = ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob;
interface ObjectChecksums {
    readonly sha256?: ArrayBuffer;
}
interface ObjectHttpMetadata {
    contentType?: string;
    contentLanguage?: string;
    contentDisposition?: string;
    contentEncoding?: string;
    cacheControl?: string;
    cacheExpiry?: Date;
}
type ObjectList = {
    objects: StoredObject[];
    delimitedPrefixes: string[];
} & ({
    truncated: true;
    cursor: string;
} | {
    truncated: false;
});
type VectorMetadataValue = string | number | boolean | string[];
type VectorMetadata = VectorMetadataValue | Record<string, VectorMetadataValue>;
type VectorFilterOperator = '$eq' | '$ne' | '$lt' | '$lte' | '$gt' | '$gte';
type VectorSetFilterOperator = '$in' | '$nin';
type VectorFilter = {
    [field: string]: Exclude<VectorMetadataValue, string[]> | null | {
        [Op in VectorFilterOperator]?: Exclude<VectorMetadataValue, string[]> | null;
    } | {
        [Op in VectorSetFilterOperator]?: Exclude<VectorMetadataValue, string[]>[];
    };
};
type VectorMetadataLevel = "all" | "indexed" | "none";
interface VectorQueryOptions {
    topK?: number;
    namespace?: string;
    returnValues?: boolean;
    returnMetadata?: boolean | VectorMetadataLevel;
    filter?: VectorFilter;
}
interface StoredVector {
    id: string;
    values: Float32Array | number[];
    namespace?: string;
    metadata?: Record<string, VectorMetadata>;
}
type VectorMatch = Pick<Partial<StoredVector>, "values"> & Omit<StoredVector, "values"> & {
    score: number;
};
interface VectorMatches {
    matches: VectorMatch[];
    count: number;
}
interface VectorMutation {
    mutationId: string;
    count: number;
}
interface VectorIndex {
    query(vector: Float32Array | number[], options?: VectorQueryOptions): Promise<VectorMatches>;
    upsert(vectors: StoredVector[]): Promise<VectorMutation>;
    deleteByIds(ids: string[]): Promise<VectorMutation>;
    getByIds(ids: string[]): Promise<StoredVector[]>;
}
type WorkerVersionMetadata = {
    id: string;
    tag: string;
    timestamp: string;
};
