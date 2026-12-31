/**
 * Baileys creates LRU caches with `ttlAutopurge: true`, which schedules one
 * timer per entry. workerd allows 10,000 pending timers per object, and a
 * first history sync exceeds that. Without autopurge, expired entries are
 * still dropped lazily on access.
 *
 * `lru-cache-real` is an npm alias so this file can import the real package
 * while wrangler aliases `lru-cache` to this shim.
 */
import { LRUCache as BaseLRUCache } from "lru-cache-real";

type ILruOptions<K extends {}, V extends {}, FC> = ConstructorParameters<
  typeof BaseLRUCache<K, V, FC>
>[0];

export class LRUCache<
  K extends {},
  V extends {},
  FC = unknown,
> extends BaseLRUCache<K, V, FC> {
  constructor(options: ILruOptions<K, V, FC>) {
    // Some Baileys caches pass only a TTL. Add a cap so they stay bounded and
    // avoid lru-cache's unbounded-cache warning.
    const bounded = { max: 100_000, ...options, ttlAutopurge: false };
    super(bounded);
  }
}

export default LRUCache;
