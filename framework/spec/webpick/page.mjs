// The walk page's script: a long list, an event log the walk reads, and a menu the page draws itself.
const long = document.getElementById('long');
for (const c of ['Argentina', 'Belgium', 'Canada', 'Denmark', 'Egypt', 'France', 'Ghana', 'Hungary', 'India', 'Japan', 'Kenya', 'Luxembourg', 'Mexico', 'Norway', 'Oman', 'Peru', 'Qatar', 'Rwanda', 'Spain', 'Togo']) {
  const o = document.createElement('option'); o.value = c.toLowerCase(); o.textContent = c; long.append(o);
}
long.value = 'norway';
window.events = [];
for (const type of ['input', 'change']) document.addEventListener(type, (e) => window.events.push(`${type}:${e.target.id}=${e.target.value}`));
const btn = document.getElementById('own-menu');
const list = document.getElementById('own-list');
btn.addEventListener('click', () => { list.hidden = !list.hidden; btn.setAttribute('aria-expanded', String(!list.hidden)); });
document.documentElement.dataset.ready = '1';
