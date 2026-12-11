import { AppProvider, useApp } from './state/app.tsx';
import { useRoute } from './state/router.ts';
import { Layout } from './components/Layout.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { SkillPage } from './pages/SkillPage.tsx';
import { BankPage } from './pages/BankPage.tsx';
import { ImportPage } from './pages/ImportPage.tsx';
import { ProfilesPage } from './pages/ProfilesPage.tsx';
import { ComparePage } from './pages/ComparePage.tsx';
import { ItemPage } from './pages/ItemPage.tsx';
import { ImpressumPage, PrivacyPage } from './pages/LegalPage.tsx';
import { SnapshotPage } from './pages/SnapshotPage.tsx';

function Routes() {
  const route = useRoute();
  const { ready } = useApp();
  return (
    <Layout route={route}>
      {!ready ? (
        <p class="muted">Loading...</p>
      ) : route.name === 'dashboard' ? (
        <DashboardPage />
      ) : route.name === 'skill' ? (
        <SkillPage key={route.skillId} skillId={route.skillId} actionId={route.actionId} />
      ) : route.name === 'item' ? (
        <ItemPage itemId={route.itemId} />
      ) : route.name === 'bank' ? (
        <BankPage itemId={route.itemId} />
      ) : route.name === 'import' ? (
        <ImportPage />
      ) : route.name === 'profiles' ? (
        <ProfilesPage />
      ) : route.name === 'impressum' ? (
        <ImpressumPage />
      ) : route.name === 'privacy' ? (
        <PrivacyPage />
      ) : route.name === 'compare' ? (
        <ComparePage profileId={route.profileId} />
      ) : route.name === 'snapshot' ? (
        <SnapshotPage payload={route.payload} />
      ) : (
        <p>Page not found.</p>
      )}
    </Layout>
  );
}

export function App() {
  return (
    <AppProvider>
      <Routes />
    </AppProvider>
  );
}
