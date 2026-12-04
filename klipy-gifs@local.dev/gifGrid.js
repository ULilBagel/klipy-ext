// SPDX-License-Identifier: GPL-3.0-or-later
// GIF thumbnail widgets: a grid of St.Buttons that each render a KLIPY GIF
// via GdkPixbuf -> St.ImageContent, animating frames with a GLib timeout.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {bytesFromDataUri, pickUrl} from './utils.js';

Gio._promisify(GdkPixbuf.PixbufAnimation, 'new_from_stream_async', 'new_from_stream_finish');

const MIN_FRAME_DELAY_MS = 20;
const UNMAPPED_POLL_MS = 400;

const STATIC_SIZES = ['sm', 'md', 'xs', 'hd'];
const ANIMATED_SIZES = ['sm', 'xs', 'md', 'hd'];

// St.ButtonMask members were renamed in GNOME 51; the old names still work
// but log deprecation warnings, so prefer the new ones when present.
const BUTTON_MASK_ALL =
    (St.ButtonMask.PRIMARY ?? St.ButtonMask.ONE) |
    (St.ButtonMask.MIDDLE ?? St.ButtonMask.TWO) |
    (St.ButtonMask.SECONDARY ?? St.ButtonMask.THREE);

// StImageContent.set_bytes() gained a leading CoglContext argument in newer
// shells. Detect which signature this shell has on first use.
let setBytesWantsContext = null;
let coglContext = null;

/**
 * Upload a pixbuf's pixels into an St.ImageContent.
 *
 * @param {St.ImageContent} content
 * @param {GdkPixbuf.Pixbuf} pixbuf
 */
function uploadPixbuf(content, pixbuf) {
    const args = [
        pixbuf.read_pixel_bytes(),
        pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        pixbuf.get_width(),
        pixbuf.get_height(),
        pixbuf.get_rowstride(),
    ];
    if (setBytesWantsContext !== false) {
        coglContext ??= global.stage.context.get_backend().get_cogl_context();
        try {
            content.set_bytes(coglContext, ...args);
            setBytesWantsContext = true;
            return;
        } catch (e) {
            if (setBytesWantsContext === true || !(e instanceof TypeError))
                throw e;
            // Older signature without the context argument.
            setBytesWantsContext = false;
        }
    }
    content.set_bytes(...args);
}

/**
 * Decode image bytes into a GdkPixbuf.PixbufAnimation off the main thread.
 *
 * @param {GLib.Bytes} bytes
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<GdkPixbuf.PixbufAnimation>}
 */
function decodeAnimation(bytes, cancellable) {
    const stream = Gio.MemoryInputStream.new_from_bytes(bytes);
    return GdkPixbuf.PixbufAnimation.new_from_stream_async(stream, cancellable);
}

function isCancelled(error) {
    return error instanceof GLib.Error &&
        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

export const GifThumbnail = GObject.registerClass(
class GifThumbnail extends St.Button {
    /**
     * @param {object} item KLIPY item
     * @param {import('./klipyClient.js').KlipyClient} client
     * @param {{size: number, animate: 'always'|'hover'|'never'}} options
     */
    _init(item, client, {size, animate}) {
        super._init({
            style_class: 'klipy-thumb',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: BUTTON_MASK_ALL,
            accessible_name: item.title || 'GIF',
        });
        this.set_size(size, size);

        this._item = item;
        this._client = client;
        this._animate = animate;
        this._cancellable = new Gio.Cancellable();

        this._content = null;
        this._contentWidth = 0;
        this._contentHeight = 0;
        this._staticPixbuf = null;
        this._iter = null;
        this._frameId = 0;
        this._animLoading = false;
        this._destroyed = false;

        this._image = new Clutter.Actor({
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
            x_expand: true,
            y_expand: true,
        });
        this.set_child(this._image);

        this.connect('destroy', () => this._onDestroy());

        this._showBlurPreview();

        if (animate === 'always') {
            this._loadAnimated();
        } else {
            this._loadStatic();
            if (animate === 'hover') {
                this.connect('notify::hover', () => {
                    if (this.hover)
                        this._loadAnimated();
                    else
                        this._stopAnimation(true);
                });
            }
        }
    }

    get item() {
        return this._item;
    }

    _showBlurPreview() {
        const bytes = bytesFromDataUri(this._item.blur_preview);
        if (!bytes)
            return;
        try {
            const loader = new GdkPixbuf.PixbufLoader();
            try {
                loader.write_bytes(bytes);
            } finally {
                loader.close();
            }
            const pixbuf = loader.get_pixbuf();
            if (pixbuf)
                this._setPixbuf(pixbuf);
        } catch (e) {
            console.debug(`klipy-gifs: blur preview failed: ${e.message}`);
        }
    }

    async _loadStatic() {
        const url = pickUrl(this._item, STATIC_SIZES, ['jpg', 'webp', 'gif']);
        if (!url)
            return;
        try {
            const bytes = await this._client.fetchBytes(url, this._cancellable);
            const anim = await decodeAnimation(bytes, this._cancellable);
            if (this._destroyed)
                return;
            this._staticPixbuf = anim.get_static_image();
            if (!this._iter && this._staticPixbuf)
                this._setPixbuf(this._staticPixbuf);
        } catch (e) {
            if (!isCancelled(e))
                console.debug(`klipy-gifs: thumbnail failed (${url}): ${e.message}`);
        }
    }

    async _loadAnimated() {
        if (this._iter || this._animLoading || this._destroyed)
            return;
        const url = pickUrl(this._item, ANIMATED_SIZES, ['gif', 'webp']);
        if (!url)
            return this._loadStatic();
        this._animLoading = true;
        try {
            const bytes = await this._client.fetchBytes(url, this._cancellable);
            const anim = await decodeAnimation(bytes, this._cancellable);
            if (this._destroyed)
                return;
            // Pointer may have left while we were downloading.
            if (this._animate === 'hover' && !this.hover)
                return;
            this._startAnimation(anim);
        } catch (e) {
            if (!isCancelled(e))
                console.debug(`klipy-gifs: animation failed (${url}): ${e.message}`);
        } finally {
            this._animLoading = false;
        }
    }

    _startAnimation(anim) {
        this._stopAnimation(false);
        if (anim.is_static_image()) {
            const pixbuf = anim.get_static_image();
            if (pixbuf) {
                this._staticPixbuf = pixbuf;
                this._setPixbuf(pixbuf);
            }
            return;
        }
        this._iter = anim.get_iter(null);
        this._setPixbuf(this._iter.get_pixbuf());
        this._scheduleFrame();
    }

    _scheduleFrame() {
        if (!this._iter || this._frameId)
            return;
        let delay = this._iter.get_delay_time();
        if (delay < 0) {
            // Single-frame "animation"; nothing more to do.
            return;
        }
        delay = Math.max(delay, MIN_FRAME_DELAY_MS);
        this._frameId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._frameId = 0;
            if (!this._iter || this._destroyed)
                return GLib.SOURCE_REMOVE;
            if (!this.mapped) {
                // Keep the timer alive cheaply while hidden, but don't upload.
                this._frameId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UNMAPPED_POLL_MS, () => {
                    this._frameId = 0;
                    this._scheduleFrame();
                    return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            }
            this._iter.advance(null);
            this._setPixbuf(this._iter.get_pixbuf());
            this._scheduleFrame();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * @param {boolean} revertToStatic whether to show the still image again
     */
    _stopAnimation(revertToStatic) {
        if (this._frameId) {
            GLib.source_remove(this._frameId);
            this._frameId = 0;
        }
        this._iter = null;
        if (revertToStatic && this._staticPixbuf && !this._destroyed)
            this._setPixbuf(this._staticPixbuf);
    }

    _setPixbuf(pixbuf) {
        if (this._destroyed)
            return;
        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        if (!this._content || this._contentWidth !== width || this._contentHeight !== height) {
            // StImageContent reports its preferred size as the aspect ratio
            // Clutter uses for RESIZE_ASPECT, so it must match the pixels.
            this._content = St.ImageContent.new_with_preferred_size(width, height);
            this._contentWidth = width;
            this._contentHeight = height;
            this._image.set_content(this._content);
        }
        try {
            uploadPixbuf(this._content, pixbuf);
        } catch (e) {
            console.warn(`klipy-gifs: texture upload failed: ${e.message}`);
        }
    }

    _onDestroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._stopAnimation(false);
        this._staticPixbuf = null;
        this._content = null;
        this._image = null;
        this._client = null;
    }
});

export const GifGrid = GObject.registerClass({
    Signals: {
        // index of the activated item, mouse button (1 = left, 2 = middle, 3 = right)
        'item-activated': {param_types: [GObject.TYPE_INT, GObject.TYPE_UINT]},
        // title of the hovered item, '' when the pointer leaves
        'item-hovered': {param_types: [GObject.TYPE_STRING]},
    },
}, class GifGrid extends St.Viewport {
    // St.Viewport implements StScrollable, which St.ScrollView requires of
    // its child; a plain St.Widget would be rejected.

    /**
     * @param {import('./klipyClient.js').KlipyClient} client
     */
    _init(client) {
        this._layout = new Clutter.GridLayout({
            row_spacing: 6,
            column_spacing: 6,
            row_homogeneous: true,
            column_homogeneous: true,
        });
        super._init({
            style_class: 'klipy-grid',
            layout_manager: this._layout,
            x_expand: true,
            y_expand: false,
        });
        this._client = client;
        this._thumbs = [];
        this._columns = 3;
        this._cellSize = 140;
        this._animate = 'always';
        this.connect('destroy', () => {
            this.clear();
            this._client = null;
        });
    }

    get spacing() {
        return this._layout.column_spacing;
    }

    get count() {
        return this._thumbs.length;
    }

    /** @returns {object|null} */
    itemAt(index) {
        return this._thumbs[index]?.item ?? null;
    }

    /**
     * @param {{columns: number, cellSize: number, animate: string}} layout
     */
    setLayout({columns, cellSize, animate}) {
        this._columns = columns;
        this._cellSize = cellSize;
        this._animate = animate;
    }

    clear() {
        const thumbs = this._thumbs;
        this._thumbs = [];
        thumbs.forEach(thumb => thumb.destroy());
    }

    /**
     * Append items in the order KLIPY returned them.
     *
     * @param {object[]} items
     */
    addItems(items) {
        for (const item of items) {
            if (!item?.file)
                continue; // nothing we can render (e.g. an ad slot without media)
            const index = this._thumbs.length;
            const thumb = new GifThumbnail(item, this._client, {
                size: this._cellSize,
                animate: this._animate,
            });
            thumb.connect('clicked', (_actor, button) => this.emit('item-activated', index, button));
            thumb.connect('notify::hover', () => {
                this.emit('item-hovered', thumb.hover ? (item.title ?? '') : '');
            });
            this._layout.attach(thumb, index % this._columns, Math.floor(index / this._columns), 1, 1);
            this._thumbs.push(thumb);
        }
    }
});
