import { bootstrapApplication } from '@angular/platform-browser';

async function bootstrapDevelopment(): Promise<void> {
  const { pathname, hostname } = window.location;
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

  if (isLoopback && /^\/ui-lab\/?$/.test(pathname)) {
    const { UiLabComponent } = await import('./app/features/ui-lab/ui-lab.component');
    await bootstrapApplication(UiLabComponent);
    document.title = 'Liquid Glass · MIXSABOR';
    document.getElementById('app-splash')?.remove();
    return;
  }

  const [{ AppComponent }, { appConfig }] = await Promise.all([
    import('./app/app.component'),
    import('./main.config')
  ]);
  await bootstrapApplication(AppComponent, appConfig);
}

void bootstrapDevelopment().catch((error: unknown) => console.error(error));
