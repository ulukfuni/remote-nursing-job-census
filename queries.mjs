// Census query matrix. Keep this list fixed for the published snapshot.
// Each query is run against every engine in ENGINES (unless overridden).
export const WINDOW_DAYS = 7;

export const QUERIES = [
  { slug: 'remote-registered-nurse', q: 'remote registered nurse' },
  { slug: 'remote-rn', q: 'remote RN' },
  { slug: 'telehealth-nurse', q: 'telehealth nurse' },
  { slug: 'telenursing', q: 'telenursing' },
  { slug: 'utilization-review-nurse', q: 'utilization review nurse' },
  { slug: 'rn-case-manager-remote', q: 'RN case manager remote' },
  { slug: 'nurse-triage-remote', q: 'nurse triage remote' },
  { slug: 'prior-authorization-nurse', q: 'prior authorization nurse' },
  { slug: 'cdi-specialist-rn', q: 'clinical documentation specialist RN' },
  { slug: 'nurse-informatics-remote', q: 'nurse informatics remote' },
  { slug: 'remote-nurse-educator', q: 'remote nurse educator' },
  { slug: 'home-health-rn-remote', q: 'home health RN remote' }
];

// US-only snapshot. `maxPages` is a hard cap, not the site's limit.
export const ENGINES = [
  {
    engine: 'google_jobs',
    maxPages: 5,
    params: { location: 'United States', gl: 'us', hl: 'en' }
  },
  {
    engine: 'indeed_jobs',
    maxPages: 1, // no documented pagination parameter: extra pages would refetch page 1
    params: { location: 'United States', gl: 'us' }
  },
  {
    engine: 'linkedin_jobs',
    maxPages: 5, // page 1 = 60, later pages = 10
    params: { location: 'United States', time_period: 'last_week' }
  },
  {
    engine: 'ziprecruiter_jobs',
    maxPages: 10, // 20 per page, 10 pages max
    params: { location: 'Remote', country: 'us', work_arrangement: 'remote', time_period: 'last_10_days' }
  }
];
