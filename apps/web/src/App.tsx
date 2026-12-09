import { Route, Routes } from "react-router-dom";
import { TonConnectUIProvider } from "@tonconnect/ui-react";
import { API_URL } from "./lib/apiClient";
import { CatalogPage } from "./routes/CatalogPage";
import { ArtworkDetailPage } from "./routes/ArtworkDetailPage";
import { CollectionPage } from "./routes/CollectionPage";
import { WalletPage } from "./routes/WalletPage";
import { ProfilePage } from "./routes/ProfilePage";
import { AdminRoutes } from "./routes/admin/AdminRoutes";
import { AuthProvider } from "./context/AuthContext";
import { AdminAuthProvider } from "./context/AdminAuthContext";
import { BottomNav } from "./components/BottomNav";

function CollectorApp() {
  return (
    <TonConnectUIProvider manifestUrl={`${API_URL}/tonconnect-manifest.json`}>
    <AuthProvider>
      <div className="mx-auto max-w-lg pb-[calc(5rem+var(--nav-bottom-gap))]">
        <Routes>
          <Route path="/" element={<CollectionPage />} />
          <Route path="/store" element={<CatalogPage />} />
          <Route path="/artworks/:id" element={<ArtworkDetailPage />} />
          <Route path="/wallet" element={<WalletPage />} />
          <Route path="/profile" element={<ProfilePage />} />
        </Routes>
      </div>
      <BottomNav />
    </AuthProvider>
    </TonConnectUIProvider>
  );
}

export function App() {
  return (
    <Routes>
      <Route
        path="/admin/*"
        element={
          <AdminAuthProvider>
            <AdminRoutes />
          </AdminAuthProvider>
        }
      />
      <Route path="/*" element={<CollectorApp />} />
    </Routes>
  );
}
