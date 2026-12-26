import { APP_NAME } from '@/lib/edition';
import { Screen } from '@/screens/Screen';

export function MandalaScreen() {
  return (
    <Screen title="Mandala" heading={APP_NAME}>
      <p className="card empty">Aquí verás tu meta central, las 8 áreas y sus acciones.</p>
    </Screen>
  );
}
