const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/g;
// discord.gg/x و discord.com/invite/x و dsc.gg و invite.gg (يتحمل مسافات حول النقطة والشرطة)
const INVITE_RE = /(?:discord(?:app)?\s*\.\s*(?:gg|com\s*\/\s*invite)|dsc\s*\.\s*gg|invite\s*\.\s*gg|discord\s*\.\s*me)\s*\/?\s*([a-z0-9-]{2,32})/gi;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()'"]+/gi;

// يرجع { hosts, codes }: النطاقات العادية، وأكواد الدعوات
function findLinks(content) {
  const text = String(content ?? '').replace(ZERO_WIDTH, '');
  const codes = [...text.matchAll(INVITE_RE)].map((m) => m[1]);
  const rest = text.replace(INVITE_RE, ' ');
  const hosts = [];
  for (const [raw] of rest.matchAll(URL_RE)) {
    try {
      const host = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw).hostname.toLowerCase().replace(/^www\./, '');
      if (host) hosts.push(host);
    } catch { /* رابط غير صالح */ }
  }
  return { hosts: [...new Set(hosts)], codes: [...new Set(codes)] };
}

const allowedHost = (host, domains) => domains.some((d) => host === d || host.endsWith(`.${d}`));

function cleanDomain(input) {
  const text = String(input ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#\s]/)[0];
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(text) ? text : null;
}

module.exports = { findLinks, allowedHost, cleanDomain };
