import clarity from './clarity.build.generated.json';
import siteConfig from '../../shared/site.config.json';

export const environment = {
  production: true,
  apiUrl: '',
  clarityEnabled: clarity.enabled,
  clarityProjectId: clarity.projectId,
  siteUrl: siteConfig.productionSiteUrl
};
