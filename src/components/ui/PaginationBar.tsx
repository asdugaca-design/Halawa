import { useEffect } from 'react';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';

interface PaginationBarProps {
  page: number;
  totalItems: number;
  pageSize?: number;
  onPageChange: (nextPage: number) => void;
}

export function PaginationBar({
  page,
  totalItems,
  pageSize = TABLE_PAGINATION_SIZE,
  onPageChange,
}: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));

  useEffect(() => {
    if (page > totalPages) {
      onPageChange(totalPages);
    } else if (page < 1) {
      onPageChange(1);
    }
  }, [page, totalPages, onPageChange]);

  if (totalItems <= pageSize) return null;

  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="px-4 py-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-gray-500 font-bold">
        عرض <strong className="text-gray-800">{start}</strong>–<strong className="text-gray-800">{end}</strong> من{' '}
        <strong className="text-gray-800">{totalItems}</strong> سجل
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          className="btn btn-secondary btn-sm"
        >
          السابق
        </button>
        <span className="px-2.5 font-mono font-extrabold text-gray-700">
          {safePage} / {totalPages}
        </span>
        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          className="btn btn-secondary btn-sm"
        >
          التالي
        </button>
      </div>
    </div>
  );
}
