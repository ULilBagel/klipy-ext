# Sourced by dev/sandbox.sh. Inspect why thumbnails might not render.
eval_js "$IND.menu.open(); 'opened'"
sleep 3
T="$IND._grid._thumbs[0]"
eval_js "JSON.stringify({count: $IND._grid.count, hasContent: !!$T._content, cw: $T._contentWidth, ch: $T._contentHeight, hasStatic: !!$T._staticPixbuf, hasIter: !!$T._iter, frameId: $T._frameId, imgSize: [$T._image.width, $T._image.height], imgContent: String($T._image.content), gravity: $T._image.content_gravity})"
echo "--- try a manual decode + upload and report the error"
eval_js "(() => { try {
  const GdkPixbuf = imports.gi.GdkPixbuf, St = imports.gi.St, Cogl = imports.gi.Cogl;
  const pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 4, 4); pb.fill(0xff0000ff);
  const c = St.ImageContent.new_with_preferred_size(4, 4);
  const info = {ctor: c.constructor.name, hasSetBytes: typeof c.set_bytes, fmt: Cogl.PixelFormat.RGBA_8888};
  const r = c.set_bytes(pb.read_pixel_bytes(), Cogl.PixelFormat.RGBA_8888, 4, 4, pb.get_rowstride());
  info.result = r; return JSON.stringify(info);
} catch (e) { return 'ERR: ' + e.message + ' | ' + e.stack; } })()"
echo "--- shell log"
shell_errors | head -20
