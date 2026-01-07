// ════════════════════════════════════════════════════════════════════════════
// ChromaDB HTTP Client (v2 API)
// Uses Obsidian's requestUrl to bypass CORS restrictions
// ════════════════════════════════════════════════════════════════════════════

import { requestUrl, RequestUrlParam, RequestUrlResponse } from "obsidian";
import type { ChromaDBSyncSettings } from "./settings";
import type { DebugLogger } from "./debug-logger";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface ChunkMetadata {
    source:          string;
    filename:        string;
    chunk_index:     number;
    total_chunks:    number;
    header_path:     string;
    outgoing_links:  string;  // JSON array as string (ChromaDB metadata limitation)
    tags:            string;  // JSON array as string
    [key: string]:   string | number | boolean;  // Frontmatter fields
}

interface ChromaCollection {
    id:       string;
    name:     string;
    metadata: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// ChromaDB Client (v2 API)
// ─────────────────────────────────────────────────────────────────────────────

export class ChromaDBClient {
    private baseUrl:        string;
    private collectionName: string;
    private collectionId:   string | null = null;
    private logger:         DebugLogger | null;

    // v2 API paths
    private tenant:   string = "default_tenant";
    private database: string = "default_database";

    constructor(settings: ChromaDBSyncSettings, logger?: DebugLogger) {
        this.baseUrl        = settings.chromaDbUrl.replace(/\/$/, "");
        this.collectionName = settings.collectionName;
        this.logger         = logger || null;
        this.log("ChromaDBClient initialized (v2 API)", { baseUrl: this.baseUrl, collection: this.collectionName });
    }

    private log(message: string, data?: unknown): void {
        if (this.logger) {
            this.logger.debug(`[ChromaDB] ${message}`, data);
        }
    }

    private get collectionsPath(): string {
        return `${this.baseUrl}/api/v2/tenants/${this.tenant}/databases/${this.database}/collections`;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // HTTP Helper - uses Obsidian's requestUrl to bypass CORS
    // ─────────────────────────────────────────────────────────────────────────

    private async request(
        url:     string,
        method:  string = "GET",
        body?:   unknown
    ): Promise<RequestUrlResponse> {
        const params: RequestUrlParam = {
            url,
            method,
            headers: { "Content-Type": "application/json" },
            throw:   false,  // Don't throw on non-2xx, we'll handle it
        };

        if (body) {
            params.body = JSON.stringify(body);
        }

        this.log(`HTTP ${method}`, { url, hasBody: !!body });

        try {
            const response = await requestUrl(params);
            this.log(`HTTP Response`, { url, status: response.status });
            return response;
        } catch (error) {
            this.logger?.error(`HTTP Request failed`, { url, method, error });
            throw error;
        }
    }

    updateSettings(settings: ChromaDBSyncSettings): void {
        this.baseUrl        = settings.chromaDbUrl.replace(/\/$/, "");
        this.collectionName = settings.collectionName;
        this.collectionId   = null;  // Reset cached ID
        this.log("Settings updated", { baseUrl: this.baseUrl, collection: this.collectionName });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Connection Test
    // ─────────────────────────────────────────────────────────────────────────

    async testConnection(): Promise<boolean> {
        const url = `${this.baseUrl}/api/v2/heartbeat`;
        this.log("Testing connection", { url });

        try {
            const response = await this.request(url);
            if (response.status !== 200) {
                this.logger?.error("Connection test failed", { status: response.status, body: response.text });
                throw new Error(`ChromaDB not reachable: ${response.status}`);
            }
            this.log("Connection test successful", { response: response.json });
            return true;
        } catch (error) {
            this.logger?.error("Connection test exception", { error: String(error) });
            throw error;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Collection Management
    // ─────────────────────────────────────────────────────────────────────────

    async ensureCollection(): Promise<string> {
        if (this.collectionId) {
            return this.collectionId;
        }

        this.log("Ensuring collection exists", { name: this.collectionName });

        // Try to get existing collection by listing all
        try {
            const response = await this.request(this.collectionsPath);
            if (response.status === 200) {
                const collections = response.json as ChromaCollection[];
                const existing = collections.find(c => c.name === this.collectionName);
                if (existing) {
                    this.collectionId = existing.id;
                    this.log("Found existing collection", { id: this.collectionId });
                    return this.collectionId;
                }
            }
        } catch (e) {
            this.logger?.error("Error listing collections", { error: String(e) });
        }

        // Create collection
        this.log("Creating new collection", { name: this.collectionName });
        const createResponse = await this.request(this.collectionsPath, "POST", {
            name:     this.collectionName,
            metadata: { "hnsw:space": "cosine" },
        });

        if (createResponse.status !== 200 && createResponse.status !== 201) {
            const err = createResponse.text;
            this.logger?.error("Failed to create collection", { status: createResponse.status, error: err });
            throw new Error(`Failed to create collection: ${err}`);
        }

        const data = createResponse.json as ChromaCollection;
        this.collectionId = data.id;
        this.log("Collection created", { id: this.collectionId });
        return this.collectionId;
    }

    async deleteCollection(): Promise<void> {
        this.log("Deleting collection", { name: this.collectionName });

        const response = await this.request(
            `${this.collectionsPath}/${this.collectionName}`,
            "DELETE"
        );

        if (response.status !== 200 && response.status !== 404) {
            throw new Error(`Failed to delete collection: ${response.status}`);
        }

        this.collectionId = null;
        this.log("Collection deleted");
    }

    async getCollectionCount(): Promise<number> {
        const collectionId = await this.ensureCollection();
        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/count`
        );

        if (response.status !== 200) {
            return 0;
        }

        return response.json as number;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Document Operations
    // ─────────────────────────────────────────────────────────────────────────

    async addDocuments(
        ids:       string[],
        documents: string[],
        metadatas: ChunkMetadata[]
    ): Promise<void> {
        if (ids.length === 0) return;

        const collectionId = await this.ensureCollection();
        this.log("Adding documents", { count: ids.length, collectionId });

        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/add`,
            "POST",
            { ids, documents, metadatas }
        );

        if (response.status !== 200 && response.status !== 201) {
            const err = response.text;
            this.logger?.error("Failed to add documents", { status: response.status, error: err });
            throw new Error(`Failed to add documents: ${err}`);
        }

        this.log("Documents added successfully");
    }

    async upsertDocuments(
        ids:       string[],
        documents: string[],
        metadatas: ChunkMetadata[]
    ): Promise<void> {
        if (ids.length === 0) return;

        const collectionId = await this.ensureCollection();
        this.log("Upserting documents", { count: ids.length });

        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/upsert`,
            "POST",
            { ids, documents, metadatas }
        );

        if (response.status !== 200 && response.status !== 201) {
            const err = response.text;
            this.logger?.error("Failed to upsert documents", { status: response.status, error: err });
            throw new Error(`Failed to upsert documents: ${err}`);
        }
    }

    async deleteBySource(sourcePath: string): Promise<void> {
        const collectionId = await this.ensureCollection();
        this.log("Deleting by source", { sourcePath });

        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/delete`,
            "POST",
            { where: { source: sourcePath } }
        );

        if (response.status !== 200) {
            const err = response.text;
            // Don't throw on "not found" - the file might not have been synced yet
            if (!err.includes("not found")) {
                this.logger?.error("Failed to delete by source", { status: response.status, error: err });
                throw new Error(`Failed to delete documents: ${err}`);
            }
        }
    }

    async deleteByIds(ids: string[]): Promise<void> {
        if (ids.length === 0) return;

        const collectionId = await this.ensureCollection();

        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/delete`,
            "POST",
            { ids }
        );

        if (response.status !== 200) {
            const err = response.text;
            throw new Error(`Failed to delete by IDs: ${err}`);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Query (for debugging/testing)
    // ─────────────────────────────────────────────────────────────────────────

    async query(
        queryText: string,
        nResults:  number = 5
    ): Promise<{ ids: string[]; documents: string[]; distances: number[] }> {
        const collectionId = await this.ensureCollection();

        const response = await this.request(
            `${this.collectionsPath}/${collectionId}/query`,
            "POST",
            {
                query_texts: [queryText],
                n_results:   nResults,
                include:     ["documents", "distances"],
            }
        );

        if (response.status !== 200) {
            const err = response.text;
            throw new Error(`Query failed: ${err}`);
        }

        const data = response.json as {
            ids:       string[][];
            documents: string[][];
            distances: number[][];
        };

        return {
            ids:       data.ids[0] || [],
            documents: data.documents[0] || [],
            distances: data.distances[0] || [],
        };
    }
}
