# Sourced by dev/sandbox.sh. Exercises the full popup flow against the mock API.

echo "--- opening the popup"
eval_js "$IND.menu.open(); 'opened'"
sleep 3
shot 01-trending
eval_js "JSON.stringify({count: $IND._grid.count, status: $IND._status.text, focusIsEntry: global.stage.get_key_focus() === $IND._entry.clutter_text})"

echo "--- typing a query"
eval_js "$IND._entry.set_text('clap'); 'typed'"
sleep 2
shot 02-search-clap
eval_js "JSON.stringify({count: $IND._grid.count, status: $IND._status.text, query: $IND._query})"

echo "--- empty result"
eval_js "$IND._entry.set_text('zzzznothing'); 'typed'"
sleep 1.5
eval_js "JSON.stringify({count: $IND._grid.count, status: $IND._status.text})"

echo "--- scroll to the bottom to trigger load-more"
eval_js "$IND._entry.set_text('everything'); 'typed'"
sleep 2
eval_js "const a = $IND._scroll.vadjustment; a.set_value(a.upper); 'scrolled'"
sleep 2.5
eval_js "JSON.stringify({count: $IND._grid.count, page: $IND._page, hasNext: $IND._hasNext})"
shot 03-scrolled

echo "--- hover shows the title in the footer"
eval_js "$IND._grid._thumbs[2].hover = true; $IND._footerLabel.text"

echo "--- click the first GIF (left = copy link)"
eval_js "$IND._settings.set_boolean('close-on-copy', false); $IND._grid._thumbs[0].emit('clicked', 1); 'clicked'"
sleep 1
eval_js "imports.gi.St.Clipboard.get_default().get_text(imports.gi.St.ClipboardType.CLIPBOARD, (c, t) => { globalThis.__klipyClip = t; }); 'requested'"
sleep 0.5
eval_js "globalThis.__klipyClip"
eval_js "JSON.stringify({osdVisible: globalThis.__Main.osdWindowManager._osdWindows.map(w => w.visible), osdLabel: globalThis.__Main.osdWindowManager._osdWindows[0]._label.text})"
shot 04-after-copy

echo "--- right click the second GIF (copies image data)"
eval_js "$IND._grid._thumbs[1].emit('clicked', 3); 'clicked'"
sleep 1.5
eval_js "imports.gi.St.Clipboard.get_default().get_mimetypes(imports.gi.St.ClipboardType.CLIPBOARD).join(',')"

echo "--- close clears the grid"
eval_js "$IND.menu.close(); 'closed'"
sleep 0.5
eval_js "JSON.stringify({countAfterClose: $IND._grid.count})"

echo "--- disable / re-enable the extension (checks cleanup)"
gnome-extensions disable "$UUID"; sleep 0.5
gnome-extensions enable "$UUID"; sleep 1
eval_js "typeof globalThis.__Main.panel.statusArea['$UUID']"

echo "--- shell log errors"
shell_errors | head -40
echo "--- mock server requests"
grep -E "GET /api|POST" "$OUT/mock.log" | sed 's/HTTP\/1.1.*//' | head -20
echo "done"
