import ActingLevelsCard from './ActingLevelsCard';
import AgentSitesCard from './AgentSitesCard';
import DefaultBrowserCard from './DefaultBrowserCard';
import SiteAccessCard from './SiteAccessCard';
import SitesCard from './SitesCard';

export default function WebsitesSection() {
  return (
    <div className="space-y-4 pb-8">
      <DefaultBrowserCard />
      <SitesCard />
      <SiteAccessCard />
      <AgentSitesCard />
      <ActingLevelsCard />
    </div>
  );
}
