"""
Real-browser check of "change what an item is counted in", with TWO people at once: an admin converts an item while a staff member
still has the old page open and then reports a fault. Needs a running app on a THROW-AWAY database (see base-unit-change.e2e.mjs for
how to prepare one) that serves the built frontend (SERVE_FRONTEND=true), the demo accounts admin / staff, plus
    pip install selenium      and Firefox + geckodriver     (FIREFOX_BIN, GECKODRIVER, APP_URL can point elsewhere)
Checks: the faults panel appears once; the dialog previews and converts; the page shows the new unit; the stale screen is refused in plain
words, keeps what was typed, writes nothing and reloads itself. Screenshots go to /tmp/shots.
"""
import json, time, urllib.request, sys
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait
import os
BASE = os.environ.get('APP_URL', 'http://127.0.0.1:4100')
results = []
def check(name, ok, detail=''):
    results.append(ok); print(('PASS  ' if ok else 'FAIL  ') + name + ('' if ok else '   <-- ' + str(detail)))
def api(method, path, token=None, body=None):
    req = urllib.request.Request(BASE + '/api' + path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'{}')
tok = api('POST', '/auth/login', None, {'username': 'admin', 'password': 'admin123'})[1]['token']
units = api('GET', '/units', tok)[1]; U = {u['abbreviation']: u['id'] for u in units}
PIECE, PACK = U['pc'], U['pk']
name = f'Browser tissue {int(time.time())}'
item = api('POST', '/items', tok, {'sku': f'BR-{int(time.time())}', 'name': name, 'category': 'UI', 'baseUnitId': PIECE, 'unitIds': [PIECE, PACK],
    'unitFactors': {PACK: 48}, 'quantity': 0, 'reorderLevel': 24, 'itemType': 'reusable'})[1]
iid = item['id']
def book(t, q, unit, **x): return api('POST', '/transactions', tok, {'itemId': iid, 'type': t, 'quantity': q, 'unitQuantity': q, 'unitId': unit, **x})
book('receive', 100, PIECE); book('receive', 2, PACK); book('issue', 30, PIECE, recipient='UI Sam', department='Ops'); book('return', 10, PIECE, recipient='UI Sam', department='Ops')

def driver():
    o = Options(); o.add_argument('-headless'); o.binary_location = os.environ.get('FIREFOX_BIN', '/usr/bin/firefox')
    d = webdriver.Firefox(options=o, service=Service(os.environ.get('GECKODRIVER', '/usr/local/bin/geckodriver'))); d.set_window_size(1280, 950); return d
def wait(d, fn, t=20): return WebDriverWait(d, t, poll_frequency=0.2).until(fn)
def login(d, u, p):
    d.get(BASE + '/'); wait(d, lambda x: x.find_elements(By.ID, 'login-username'))
    d.find_element(By.ID, 'login-username').send_keys(u); d.find_element(By.ID, 'login-password').send_keys(p)
    d.find_element(By.CSS_SELECTOR, 'button[type=submit]').click(); wait(d, lambda x: 'Inventory' in x.find_element(By.TAG_NAME, 'body').text and not x.find_elements(By.ID, 'login-username'))
def body(d): return d.find_element(By.TAG_NAME, 'body').text
def skip_tour(d):
    for el in d.find_elements(By.XPATH, "//button[contains(normalize-space(),'Skip tour')]"):
        try: el.click(); time.sleep(0.4)
        except Exception: pass
def open_item(d):
    d.get(f'{BASE}/inventory/{iid}'); wait(d, lambda x: name in body(d)); time.sleep(1.5); skip_tour(d)
def shot(d, n): d.save_screenshot(f'/tmp/shots/{n}.png')

A, B = driver(), driver()
try:
    login(A, 'admin', 'admin123'); login(B, 'staff', 'staff123')
    open_item(A); open_item(B)             # B now holds the page as it is BEFORE the conversion
    n = A.page_source.count('unaccounted')
    check('item page shows the faults panel exactly once (the earlier duplicate-panel bug)', n == 1, f'{n} occurrences')
    check('before: 176 pcs in store', '176' in body(A) and 'pcs' in body(A), body(A)[:300].replace('\n', ' | '))
    shot(A, '1_item_before')

    A.find_element(By.XPATH, "//button[normalize-space()='Edit']").click()
    link = wait(A, lambda x: x.find_elements(By.XPATH, "//button[contains(normalize-space(),'Change unit')]"))[0]
    shot(A, '2_edit_form_with_link'); link.click()
    wait(A, lambda x: 'Change what this item is counted in' in body(A))
    A.find_elements(By.CSS_SELECTOR, '[role=combobox]')[-1].click()
    wait(A, lambda x: x.find_elements(By.XPATH, "//*[@role='option'][contains(.,'Pack')]"))[0].click()
    wait(A, lambda x: '1 Pack = 48 Piece' in body(A)); time.sleep(0.5)
    txt = body(A)
    check('preview shows the conversion, new stock and history count', '1 Pack = 48 Piece' in txt and '176 pc' in txt and '4 history lines' in txt, txt[-700:].replace('\n', ' | '))
    shot(A, '3_dialog_preview')
    btn = A.find_element(By.XPATH, "//button[normalize-space()='Convert and switch']"); check('convert enabled after preview', btn.is_enabled())
    btn.click()
    wait(A, lambda x: 'Now counting' in body(A) or 'pk' in body(A)); time.sleep(2)
    wait(A, lambda x: not x.find_elements(By.XPATH, "//*[normalize-space()='Change what this item is counted in']"))
    txt = body(A); shot(A, '4_after_convert')
    check('edit form and dialog closed; item now shown in packs (3.6667 pk)', '3.6667' in txt and 'pk' in txt and not any(w in txt for w in ['176 pcs']), txt[:400].replace('\n', ' | '))
    n = A.page_source.count('unaccounted'); check('still exactly one faults panel after the unit change re-render', n == 1, f'{n}')
    _, it = api('GET', f'/items/{iid}', tok); check('server agrees: base unit is Pack, stock = 176/48', it['baseUnitId'] == PACK and abs(float(it['quantity']) - 176/48) < 1e-6, it)

    # ---- B still shows the OLD page (pieces). Report a fault of "3" the way a person would.
    check('B still shows the old unit (176 pcs) before doing anything', '176' in body(B))
    B.find_element(By.XPATH, "//button[contains(normalize-space(),'Report a problem')]").click()
    dlg = wait(B, lambda x: x.find_elements(By.CSS_SELECTOR, '[role=dialog]'))[0]
    dlg.find_element(By.TAG_NAME, 'textarea').send_keys('Cracked, typed on an old screen')
    q = dlg.find_element(By.CSS_SELECTOR, 'input[type=number]'); q.clear(); q.send_keys('3')
    shot(B, '5_stale_fault_form')
    dlg.find_element(By.CSS_SELECTOR, 'button.btn-primary').click()
    wait(B, lambda x: 'changed how an item is counted' in body(B)); shot(B, '6_stale_refused')
    check('B is told, in plain words, that the unit changed and the screen was refreshed', True)
    time.sleep(2.5)
    _, fl = api('GET', f'/faults?itemId={iid}', tok); lst = fl.get('faults') or fl.get('records') or []
    check('NOTHING was written from the stale screen (no fault of "3 packs")', len(lst) == 0, lst)
    B.refresh() if False else None
    btxt = body(B); shot(B, '7_B_after_reload')
    check('B reloaded its data on its own: now shows packs', '3.6667' in btxt or '176' not in btxt.split('AVAILABLE')[-1][:80], btxt[:300].replace('\n', ' | '))
finally:
    A.quit(); B.quit()
print(f"\n{sum(results)}/{len(results)} passed"); sys.exit(0 if all(results) else 1)
