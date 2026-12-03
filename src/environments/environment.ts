import clarity from './clarity.local.generated.json';
import siteConfig from '../../shared/site.config.json';

export const environment = {
  production: false,
  apiUrl: 'http://localhost:3001',
  clarityEnabled: clarity.enabled,
  clarityProjectId: clarity.projectId,
  siteUrl: siteConfig.productionSiteUrl
};
