import type { Wallet } from './domain/types';
import { walletProduct } from './wallet-products';

type BrandableWallet = Pick<Wallet, 'name' | 'bank' | 'medium' | 'cardNetwork'>;

/** Logo aset yang konsisten untuk ringkasan beranda dan sumber dana transaksi. */
export function walletBrandLogo(wallet: BrandableWallet): string | undefined {
  if (wallet.medium === 'cash') return '/brand/dompet-logo.png';
  if (wallet.bank === 'BCA') {
    if (wallet.medium === 'credit') return '/brand/bca-kredit.png';
    const name = wallet.name.toLocaleLowerCase('id-ID');
    if (name.includes('platinum')) return '/brand/bca-platinum-debit.png';
    if (name.includes('gold')) return '/brand/bca-gold-debit.png';
    return '/brand/bca-blue-debit.png';
  }
  return walletProduct(wallet.medium, wallet.bank)?.logo;
}

/** Logo jaringan selalu dirender sebagai identitas pendamping produk dompet. */
export function walletNetworkLogo(wallet: Pick<Wallet, 'cardNetwork'>): string | undefined {
  if (wallet.cardNetwork === 'visa') return '/brand/visa-logo-transparent.png';
  if (wallet.cardNetwork === 'mastercard') return '/brand/mastercard-logo-transparent.png';
  if (wallet.cardNetwork === 'gpn') return '/brand/gpn-logo-transparent.png';
}

/** Nama dompet dari yang terpendek, mis. "Kredit", "Kredit BCA", lalu nama lengkapnya. */
const walletNameChoices = (wallet: BrandableWallet) => {
  if (wallet.medium === 'cash') return ['Tunai', wallet.name];
  const brand = (wallet.bank || wallet.name).trim().replace(/^Bank\s+/i, '');
  if (wallet.medium === 'credit') return ['Kredit', `Kredit ${brand}`, wallet.name];
  return [brand.replace(/\s+(by\s+)?BCA$/i, ''), wallet.name];
};

/** Nama terpendek yang masih membedakan tiap dompet, untuk baris daftar yang sempit. */
export const walletShortNames = <T extends BrandableWallet & Pick<Wallet, 'id'>>(wallets: T[]) =>
  new Map(wallets.map((wallet) => [
    wallet.id,
    walletNameChoices(wallet).find((name) =>
      wallets.every((other) => other.id === wallet.id || !walletNameChoices(other).includes(name)),
    ) ?? wallet.name,
  ]));

/** Inisial fallback juga berasal dari produk, bukan nama custom. */
export const walletProductInitial = (wallet: BrandableWallet) => {
  const identity = (wallet.bank || wallet.name).trim();
  const words = identity.split(/\s+/);
  return (words.length === 1 ? identity : words.map((part) => part[0]).join(''))
    .slice(0, 3)
    .toUpperCase();
};
