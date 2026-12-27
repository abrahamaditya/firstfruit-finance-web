import type { CategoryOption } from './domain/categories';

/**
 * Menyisipkan entitas yang sudah tertaut ke transaksi (piutang lunas, dompet arsip) ke
 * daftar pilihan, supaya form edit menampilkan namanya dan bukan id-nya.
 */
export function withLinkedOption(
  options: CategoryOption[],
  linked: CategoryOption | undefined,
  selectedValue: string | undefined,
): CategoryOption[] {
  if (!linked) return options;
  if (options.some((option) => option.value === linked.value)) {
    return options.map((option) => (option.value === linked.value ? { ...option, ...linked } : option));
  }
  return selectedValue === linked.value
    ? [linked, ...options.filter((option) => option.value)]
    : options;
}
