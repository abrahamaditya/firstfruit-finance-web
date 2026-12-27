'use client';

import { usePlans, useDashboard, useReceivables, useReminders, useSubscriptions } from '../../application/hooks';

/** Kerangka selagi data dimuat, supaya layar tidak sempat terbaca sebagai "kosong" atau Rp 0. */
export function Skeleton({ rows, hero = false }: { rows: number; hero?: boolean }) {
  return (
    <div className="skeleton" role="status" aria-label="Memuat">
      {hero && <div className="skeleton-hero"><i /><i /></div>}
      {Array.from({ length: rows }, (_, index) => <div className="skeleton-row" key={index}><i /><i /></div>)}
    </div>
  );
}

/** Layar baru tampil setelah semua koleksinya ada; sesudah itu data lama dipakai dari cache. */
export function DataGate({ children }: { children: React.ReactNode }) {
  const loading = [useDashboard(), useReceivables(), useSubscriptions(), useReminders(), usePlans()]
    .some((collection) => collection.loading);
  return loading ? <Skeleton rows={5} hero /> : <>{children}</>;
}
