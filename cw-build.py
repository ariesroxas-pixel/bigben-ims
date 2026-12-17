# Builds the multi-warehouse CW app: the original CW single file (base.html) with
#  - the IMS Supabase project settings (publishable key only),
#  - the warehouse-aware storage layer (shim.js),
#  - the warehouse add-on (warehouse.js), the notes add-ons (notes.js) the tools inventory (tools.js) and the item-type flow with item codes (flow.js).
# Usage: python3 build.py base.html out/index.html
import re, sys, pathlib

here = pathlib.Path(__file__).parent
base, out = sys.argv[1], sys.argv[2]
s = open(base, encoding="utf-8").read()

URL = "https://mpxhmjhfchimohzsujmi.supabase.co"
KEY = re.search(r'key:\s*"(sb_publishable_[^"]+)"', open(here.parent / "config.js").read()).group(1)
OLD_REF = "jkuaqsvoyeehysrnhyhh"

def one(old, new):
    global s
    n = s.count(old)
    assert n == 1, (old[:80], n)
    s = s.replace(old, new)

# 1. project settings
s, n = re.subn(r'(<template id="supabase-settings">).*?(</template>)',
               lambda m: f'{m.group(1)}\n      url: "{URL}"\n      key: "{KEY}"\n  {m.group(2)}', s, count=1, flags=re.S)
assert n == 1
s = s.replace(OLD_REF + ".supabase.co", "mpxhmjhfchimohzsujmi.supabase.co")
assert OLD_REF not in s, "old project still referenced"

# 1b. the CW's own "Encode purchase order" and "type the PO# to load it" (built in, switched off): on, for the Special PO flow
one("var Za=!1,", "var Za=!0,")

# 2. storage layer
blocks = list(re.finditer(r"<script([^>]*)>(.*?)</script>", s, re.S))
shim = [b for b in blocks if "Supabase storage for the IM Big Ben" in b.group(2)]
assert len(shim) == 1
b = shim[0]
s = s[:b.start(2)] + "\n" + open(here / "shim.js", encoding="utf-8").read() + "\n" + s[b.end(2):]

# 3. warehouse add-on right after the extras script
blocks = list(re.finditer(r"<script([^>]*)>(.*?)</script>", s, re.S))
extras = [b for b in blocks if "window.__appReceiverList=true" in b.group(2)]
assert len(extras) == 1
addon = open(here / "warehouse.js", encoding="utf-8").read() + "\n" + open(here / "notes.js", encoding="utf-8").read() + "\n" + open(here / "tools.js", encoding="utf-8").read() + "\n" + open(here / "flow.js", encoding="utf-8").read()
s = s[:extras[0].end()] + "\n<script>\n" + addon + "\n</script>" + s[extras[0].end():]

# 4. build label
s, n = re.subn(r'window\.APP_BUILD = "([^"]*)"', lambda m: f'window.APP_BUILD = "{m.group(1)} + multi-warehouse-2 notes-A tools flow"', s, count=1)
assert n == 1

pathlib.Path(out).parent.mkdir(parents=True, exist_ok=True)
open(out, "w", encoding="utf-8").write(s)
print("built", out, len(s))
