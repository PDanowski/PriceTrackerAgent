import { useState, useMemo } from 'react';
import { Product } from '../types';
import { filterProducts } from '../utils/productFilter';

export function useProductFilter(products: Product[]) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedColorBadge, setSelectedColorBadge] = useState('all');

  const filteredProducts = useMemo(() => {
    return filterProducts(products, searchQuery, selectedColorBadge);
  }, [products, searchQuery, selectedColorBadge]);

  return {
    searchQuery,
    setSearchQuery,
    selectedColorBadge,
    setSelectedColorBadge,
    filteredProducts,
  };
}
