import json
import re

from dockcast import data, hud


def embedded(page, name):
    match = re.search(rf"window\.{name} = (.*?);\n", page)
    assert match, name
    return json.loads(match.group(1))


def test_script_json_cannot_close_the_script_tag():
    text = hud.script_json({"name": "</script><script>alert(1)</script> & <!--"})
    assert "<" not in text and ">" not in text and "&" not in text
    assert json.loads(text)["name"].startswith("</script>")


def test_page_inlines_data_map_fonts_and_scripts():
    payload = data.load_sample_payload()
    payload["rows"][0][0] = "</script><b>x</b>"
    page = hud.build_html(payload, data.load_base_map())
    assert page.count("</script>") == 3  # data, Preact + htm, HUD
    assert embedded(page, "DOCKCAST_DATA")["rows"][0][0] == "</script><b>x</b>"
    assert embedded(page, "DOCKCAST_MAP")["source"].startswith("Boston neighborhoods")
    assert page.count("@font-face") == len(hud.FONTS)
    assert "https://" not in page.split("<script>")[0]  # no external fonts or styles
    assert "class Tactical extends Component" in page
