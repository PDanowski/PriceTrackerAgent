import { Product } from '../types';

export function filterProducts(
  products: Product[],
  searchQuery: string,
  selectedColorBadge: string
): Product[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return products.filter((product) => {
    const matchesSearch =
      !normalizedQuery ||
      product.title.toLowerCase().includes(normalizedQuery) ||
      product.url.toLowerCase().includes(normalizedQuery) ||
      Boolean(product.category && product.category.toLowerCase().includes(normalizedQuery));

    const matchesBadge =
      selectedColorBadge === 'all' ||
      (selectedColorBadge === 'none'
        ? !product.colorBadge
        : product.colorBadge === selectedColorBadge);

    return matchesSearch && matchesBadge;
  });
}
