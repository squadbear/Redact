// LRU of rendered page bitmaps (ImageBitmap ~ width*height*4 bytes: an A4 page at 2x DPR ~ 14 MB). Evicted bitmaps
// are closed immediately so their memory is returned without waiting for GC.

export interface Closable {
  close(): void;
}

export class BitmapLru<T extends Closable = ImageBitmap> {
  private map = new Map<string, T>();
  constructor(private max: number) {}

  get size(): number {
    return this.map.size;
  }

  get(key: string): T | undefined {
    const v = this.map.get(key);
    if (v) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  set(key: string, value: T): void {
    const old = this.map.get(key);
    if (old && old !== value) old.close();
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) {
      const [k, v] = this.map.entries().next().value as [string, T];
      this.map.delete(k);
      v.close();
    }
  }

  /** Drops (and closes) entries whose key matches. */
  deleteWhere(pred: (key: string) => boolean): void {
    for (const [k, v] of [...this.map])
      if (pred(k)) {
        this.map.delete(k);
        v.close();
      }
  }

  clear(): void {
    for (const v of this.map.values()) v.close();
    this.map.clear();
  }
}
