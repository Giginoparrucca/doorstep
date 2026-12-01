import {securityHeaders} from './security-headers.mjs';
const base = {
  "regions": [
    "dub1"
  ],
  "rewrites": [
    {source:'/api/csp-report',destination:'/api/guest?csp_report=1'},
    {source:'/api/host-terms',destination:'/api/guest?host_terms=1'},
    {source:'/api/onboarding-stop',destination:'/api/send-arrival-reminders?onboarding_stop=1'},
    {
      "source": "/api/guest-chat",
      "destination": "/api/guest"
    }
  ],
  "crons": [
    {
      "path": "/api/ical-sync",
      "schedule": "0 4 * * *"
    },
    {
      "path": "/api/send-arrival-reminders",
      "schedule": "5 * * * *"
    }
  ],
  "functions": {
    "api/alloggiati.js": {
      "includeFiles": "lib/**",
      "maxDuration": 60
    },
    "api/guest.js": {
      "includeFiles": "lib/**"
    },
    "api/admin-host-health.js": {
      "includeFiles": "lib/**"
    },
    "api/ical-sync.js": {
      "includeFiles": "lib/**",
      // Round 80: the daily AI model check (≤ 25 s) runs before the calendar sync.
      "maxDuration": 120
    },
    "api/chat.js": {
      "includeFiles": "lib/**",
      "maxDuration": 60
    },
    // Round 79: check-in video conversion. The ffmpeg binary is not traced
    // automatically (ffmpeg-static resolves it at runtime), so it is listed.
    "api/entry-media-convert.js": {
      "includeFiles": "node_modules/ffmpeg-static/ffmpeg",
      "maxDuration": 300
    }
  },
  "buildCommand": "node scripts/build-config.mjs",
  "headers": [
    {source:'/(.*)',headers:securityHeaders},
    {
      "source": "/app-config.js",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-store"
        }
      ]
    },
    {
      "source": "/app-bootstrap.js",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache"
        }
      ]
    }
  ],
  "outputDirectory": "."
};

export function deploymentConfig(env = process.env) {
  const mode = env.APP_ENV || "production";
  if (mode !== "production") throw new Error("Invalid APP_ENV");
  return { ...structuredClone(base), crons: structuredClone(base.crons) };
}
