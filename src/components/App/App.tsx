import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

import { CatalogPage } from '../CatalogPage';
import { ItemDetailPage } from '../ItemDetailPage';
import { AdminPage } from '../AdminPage/AdminPage';

export function App(): ReactElement {
  return (
    <Routes>
      <Route path="/" element={<CatalogPage />} />
      <Route path="/item/:id" element={<ItemDetailPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
