// Synthetic local fixtures only. Never an authentication provider.
export const demoEmails = ['a','b','c','d','new'].map(name => `${name}@example.test`);
export const syntheticAccounts = ['A', 'B', 'C', 'D', 'new'].map((id, index) => ({
  id, email: demoEmails[index], name: ['Alex', 'Blair', 'Casey', 'Drew', 'New resident'][index],
  role: id === 'A' ? 'primary owner' : id === 'B' ? 'owner' : id === 'new' ? 'no household yet' : 'resident',
}));
export function identifyDemo(email, password, enabled) {
  if (!enabled || password !== 'demo-only' || typeof email !== 'string') return null;
  const index = demoEmails.indexOf(email.trim().toLowerCase());
  return index < 0 ? null : ['A','B','C','D','new'][index];
}
export const publicSections = ['login','register','recovery'];
export const accountSections = ['households','household-add','join','account'];
