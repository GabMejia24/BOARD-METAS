import { useEffect, useState } from 'react';
import { useAuth } from '@/auth/AuthProvider';
import { accountKeys, deviceStore } from '@/offline/deviceStore';
import { motionAllowed } from '@/ui/motion';

/** True the first time this device shows that completed area, and never where less motion is asked. */
export function useLightOnce(areaId: string | null) {
  const { userId } = useAuth();
  const [lit, setLit] = useState<string | null>(null);

  useEffect(() => {
    if (!areaId) return;
    const key = accountKeys.lit(userId!) + areaId;
    if (deviceStore.get(key) !== null) return;
    deviceStore.set(key, '1');
    if (motionAllowed()) setLit(areaId);
  }, [areaId, userId]);

  return areaId !== null && lit === areaId;
}
