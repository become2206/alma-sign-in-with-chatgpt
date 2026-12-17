/** Account-scoped catalog, TTL and single-flight refresh. No cross-account fallback. */
export interface CatalogStorage { get<T>(key:string): Promise<T | undefined>; set<T>(key:string,value:T): Promise<void>; }
export class AccountCatalog<T> {
    private memory = new Map<string,{items:T[];at:number}>();
    private pending = new Map<string,Promise<T[]>>();
    private generation = new Map<string,number>();
    constructor(private storage: CatalogStorage, private fetchCatalog:(id:string)=>Promise<T[]>, private ttl=15*60_000, private clock=Date.now) {}
    private key(id:string) { return `codex-catalog-v2:${encodeURIComponent(id)}`; }
    invalidate(id:string): void { this.memory.delete(id); this.pending.delete(id); this.generation.set(id,(this.generation.get(id)??0)+1); }
    async load(id:string, force=false): Promise<T[]> {
        const cached = this.memory.get(id);
        if (!force && cached && this.clock()-cached.at < this.ttl) return cached.items;
        const pending = this.pending.get(id); if (pending) return pending;
        const gen = this.generation.get(id)??0;
        const run = (async()=>{
            let old = cached;
            if (!old && gen === 0) { try { const v = await this.storage.get<{items:T[];at:number}>(this.key(id)); if (v && Array.isArray(v.items) && typeof v.at==='number' && Number.isFinite(v.at)) old=v; } catch { /* offline storage */ } }
            if ((this.generation.get(id)??0)!==gen) return [];
            if (!force && old && this.clock()-old.at < this.ttl) {this.memory.set(id,old); return old.items;}
            try {
                const items = await this.fetchCatalog(id);
                if ((this.generation.get(id)??0)!==gen) return [];
                const value={items,at:this.clock()}; this.memory.set(id,value);
                try { await this.storage.set(this.key(id),value); } catch { /* cache failure isn't auth failure */ }
                return items;
            } catch { if ((this.generation.get(id)??0)!==gen) return []; return old?.items??[]; }
        })();
        this.pending.set(id,run);
        try { return await run; } finally { if (this.pending.get(id)===run) this.pending.delete(id); }
    }
}
