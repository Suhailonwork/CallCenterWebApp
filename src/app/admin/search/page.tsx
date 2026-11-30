import { DispositionSearch } from '@/components/DispositionSearch';

export const dynamic = 'force-dynamic';

export default function AdminSearchPage() {
  return <DispositionSearch historyBase="/admin/customers" />;
}
