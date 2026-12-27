// What the typecheck of this repository (Node) needs to know about the Deno
// entry files. Deno does not read this file.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response | Promise<Response>): void;
};

declare module 'npm:@supabase/supabase-js@2.121.0' {
  export { createClient } from '@supabase/supabase-js';
}

declare module 'npm:web-push@4.0.0' {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
      urgency: 'high';
    },
  ): {
    method: string;
    endpoint: string;
    headers: Record<string, string | number>;
    body: ArrayLike<number> | null;
  };
}
