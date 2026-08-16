import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Product } from '../src/types';
import { removeProductFromList } from '../src/utils/productManager';

describe('useProducts / Product Deletion Logic', () => {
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
        lastChecked: new Date().toISOString(),
        priceHistory: [],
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
        lastChecked: new Date().toISOString(),
        priceHistory: [],
        status: 'active',
      },
    ];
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
});
