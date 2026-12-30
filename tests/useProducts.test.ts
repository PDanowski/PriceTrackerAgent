import { describe, it, expect, beforeEach } from 'vitest';
import { Product } from '../src/types';
import {
  addProductToList,
  removeProductFromList,
  updateProductPrice,
  saveProductsToStorage,
  loadProductsFromStorage,
} from '../src/utils/productManager';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe('useProducts / Product Manager Logic', () => {
  let initialProducts: Product[];

  beforeEach(() => {
    initialProducts = [
      {
        id: 'prod-1',
        title: 'Sony WH-1000XM5 Słuchawki',
        url: 'https://www.sony.pl/headphones',
        currentPrice: 1499,
        previousPrice: 1599,
        lowestPrice: 1399,
        currency: 'zł',
        inStock: true,
        lastChecked: '2026-12-01T10:00:00.000Z',
        priceHistory: [{ timestamp: '2026-11-30T10:00:00.000Z', price: 1599 }],
        status: 'active',
      },
      {
        id: 'prod-2',
        title: 'Kawa Ziarnista Arabica 1kg',
        url: 'https://sklep.pl/kawa',
        currentPrice: 89,
        previousPrice: null,
        lowestPrice: 89,
        currency: 'zł',
        inStock: true,
        lastChecked: '2026-12-01T10:00:00.000Z',
        priceHistory: [],
        status: 'active',
      },
    ];
  });

  it('adds a new product at the top of the list with initial history entry', () => {
    const updated = addProductToList(initialProducts, {
      title: 'Logitech MX Master 3S',
      url: 'https://example.com/mx3s',
      currentPrice: 399,
      previousPrice: null,
      lowestPrice: 399,
      currency: 'zł',
      inStock: true,
      lastChecked: null,
    });
    expect(updated.length).toBe(3);
    expect(updated[0].title).toBe('Logitech MX Master 3S');
    expect(updated[0].priceHistory.length).toBe(1);
    expect(updated[0].status).toBe('active');
  });

  it('updates product price on valid scrape and preserves lastChecked on failed scrape', () => {
    const unchanged = updateProductPrice(initialProducts, 'prod-1', { price: 0, title: '403 Forbidden' });
    expect(unchanged[0].lastChecked).toBe('2026-12-01T10:00:00.000Z');
    expect(unchanged[0].title).toBe('Sony WH-1000XM5 Słuchawki');

    const updated = updateProductPrice(initialProducts, 'prod-1', {
      price: 1299,
      title: 'Sony WH-1000XM5 Wireless',
      inStock: true,
    });
    expect(updated[0].currentPrice).toBe(1299);
    expect(updated[0].lowestPrice).toBe(1299);
    expect(updated[0].status).toBe('alert');
    expect(updated[0].lastChecked).not.toBe('2026-12-01T10:00:00.000Z');
  });

  it('deletes a target product from the products list by ID', () => {
    const updated = removeProductFromList(initialProducts, 'prod-1');
    expect(updated.length).toBe(1);
    expect(updated[0].id).toBe('prod-2');
  });

  it('returns unchanged list if deleting non-existing product ID', () => {
    const updated = removeProductFromList(initialProducts, 'non-existing-id');
    expect(updated.length).toBe(2);
    expect(updated[0].id).toBe('prod-1');
    expect(updated[1].id).toBe('prod-2');
  });

  it('saves and loads products using injected storage adapter', () => {
    const memory = createMemoryStorage();
    saveProductsToStorage(initialProducts, memory);
    const loaded = loadProductsFromStorage([], memory);
    expect(loaded).toHaveLength(2);
    expect(loaded[0].id).toBe('prod-1');
  });
});
