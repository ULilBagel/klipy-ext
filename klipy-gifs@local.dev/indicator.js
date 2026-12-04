// SPDX-License-Identifier: GPL-3.0-or-later
// The top-bar button and its popup: search entry, scrolling GIF grid,
// "Powered by KLIPY" footer, copy-to-clipboard handling.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {GifGrid} from './gifGrid.js';
import {KlipyError} from './klipyClient.js';
import {pickUrl} from './utils.js';

const SEARCH_DEBOUNCE_MS = 350;
const LOAD_MORE_THRESHOLD_PX = 120;

const LAYOUT_KEYS = ['grid-columns', 'grid-rows', 'thumbnail-size', 'animate-previews'];
const REFRESH_KEYS = ['api-key', 'api-base-url', 'locale', 'content-filter', 'per-page', 'customer-id'];

export const KlipyIndicator = GObject.registerClass(
class KlipyIndicator extends PanelMenu.Button {
    /**
     * @param {import('resource:///org/gnome/shell/extensions/extension.js').Extension} extension
     * @param {import('./klipyClient.js').KlipyClient} client
     * @param {Gio.Settings} settings
     */
    _init(extension, client, settings) {
        super._init(0.5, 'Klipy GIFs', false);

        this._extension = extension;
        this._client = client;
        this._settings = settings;

        this._query = '';
        this._page = 0;
        this._hasNext = false;
        this._loadToken = null;      // Gio.Cancellable of the in-flight page load
        this._cancellable = null;    // Gio.Cancellable for the current query
        this._searchTimeoutId = 0;
        this._focusIdleId = 0;
        this._destroyed = false;

        this._gicon = new Gio.FileIcon({
            file: extension.dir.get_child('icons').get_child('klipy-gifs-symbolic.svg'),
        });
        this.add_child(new St.Icon({gicon: this._gicon, style_class: 'system-status-icon'}));

        this._buildPopup();
        this._applyLayoutSettings();

        this.menu.connect('open-state-changed', (_menu, open) => this._onOpenStateChanged(open));
        this._settingsChangedId = settings.connect('changed', (_s, key) => this._onSettingChanged(key));
        this.connect('destroy', () => this._onDestroy());
    }

    _buildPopup() {
        const box = new St.BoxLayout({
            style_class: 'klipy-popup',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        // Search. KLIPY's attribution rules require the "Search KLIPY" placeholder.
        this._entry = new St.Entry({
            style_class: 'klipy-search-entry',
            hint_text: 'Search KLIPY',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'klipy-entry-icon'}),
        });
        this._clearIcon = new St.Icon({icon_name: 'edit-clear-symbolic', style_class: 'klipy-entry-icon'});
        this._entry.connect('secondary-icon-clicked', () => this._entry.set_text(''));
        const clutterText = this._entry.clutter_text;
        clutterText.connect('text-changed', () => this._onTextChanged());
        clutterText.connect('activate', () => this._runSearchNow());
        clutterText.connect('key-press-event', (_actor, event) => {
            // Down arrow jumps from the entry into the grid.
            if (event.get_key_symbol() === Clutter.KEY_Down && this._grid.count > 0) {
                this._grid.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        box.add_child(this._entry);

        // Status line (loading / errors / empty states).
        this._status = new St.Label({
            style_class: 'klipy-status',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._status.clutter_text.line_wrap = true;
        this._status.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE
        box.add_child(this._status);

        // Scrolling grid.
        this._grid = new GifGrid(this._client);
        this._grid.connect('item-activated', (_grid, index, button) => {
            this._onItemActivated(index, button).catch(e => console.warn(`klipy-gifs: copy failed: ${e.message}`));
        });
        this._grid.connect('item-hovered', (_grid, title) => this._setFooterText(title));

        this._scroll = new St.ScrollView({
            style_class: 'klipy-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._scroll.set_child(this._grid);
        this._scroll.vadjustment.connect('notify::value', () => this._maybeLoadMore());
        this._scroll.vadjustment.connect('notify::upper', () => this._maybeLoadMore());
        box.add_child(this._scroll);

        // Footer: attribution + settings.
        const footer = new St.BoxLayout({style_class: 'klipy-footer', x_expand: true});
        this._footerLabel = new St.Label({
            text: 'Powered by KLIPY',
            style_class: 'klipy-footer-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._footerLabel.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        const prefsButton = new St.Button({
            style_class: 'klipy-footer-button',
            can_focus: true,
            accessible_name: 'Klipy GIFs settings',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', icon_size: 16}),
        });
        prefsButton.connect('clicked', () => {
            this.menu.close();
            this._extension.openPreferences();
        });
        footer.add_child(this._footerLabel);
        footer.add_child(prefsButton);
        box.add_child(footer);

        this.menu.box.add_child(box);
    }

    _applyLayoutSettings() {
        const columns = this._settings.get_int('grid-columns');
        const rows = this._settings.get_int('grid-rows');
        const cellSize = this._settings.get_int('thumbnail-size');
        const animate = this._settings.get_string('animate-previews');
        const spacing = this._grid.spacing;

        this._grid.setLayout({columns, cellSize, animate});
        this._cellSize = cellSize;

        const width = columns * cellSize + (columns - 1) * spacing;
        const height = rows * cellSize + (rows - 1) * spacing;
        this._scroll.set_size(width, height);
    }

    _onSettingChanged(key) {
        if (LAYOUT_KEYS.includes(key)) {
            this._applyLayoutSettings();
            if (this.menu.isOpen)
                this._startQuery(this._query);
        } else if (REFRESH_KEYS.includes(key) && this.menu.isOpen) {
            this._startQuery(this._query);
        }
    }

    _onOpenStateChanged(open) {
        if (open) {
            this._startQuery(this._entry.get_text().trim());
            // The menu manager grabs focus for the menu actor right after this
            // handler runs, so defer moving it to the entry.
            if (!this._focusIdleId) {
                this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._focusIdleId = 0;
                    if (this.menu.isOpen)
                        this._entry.grab_key_focus();
                    return GLib.SOURCE_REMOVE;
                });
            }
        } else {
            this._cancelPending();
            // Drop decoded frames; media is re-fetched from KLIPY on next open.
            this._grid.clear();
            this._setStatus('');
            this._setFooterText('');
        }
    }

    _onTextChanged() {
        const text = this._entry.get_text();
        this._entry.set_secondary_icon(text ? this._clearIcon : null);
        if (this._searchTimeoutId)
            GLib.source_remove(this._searchTimeoutId);
        this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
            this._searchTimeoutId = 0;
            this._startQueryIfChanged(text.trim());
            return GLib.SOURCE_REMOVE;
        });
    }

    _runSearchNow() {
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = 0;
        }
        this._startQueryIfChanged(this._entry.get_text().trim());
    }

    _startQueryIfChanged(q) {
        if (q !== this._query)
            this._startQuery(q);
    }

    /**
     * Reset the grid and load the first page of `q` ('' means trending).
     *
     * @param {string} q
     */
    _startQuery(q) {
        this._cancelPending();
        this._cancellable = new Gio.Cancellable();
        this._query = q;
        this._page = 0;
        this._hasNext = false;
        this._grid.clear();
        this._scroll.vadjustment.set_value(0);
        this._loadPage();
    }

    _cancelPending() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._loadToken = null;
    }

    async _loadPage() {
        if (this._loadToken || !this.menu.isOpen)
            return;

        if (!this._client.hasApiKey) {
            this._setStatus('Add your KLIPY API key in the extension settings (gear icon below).', true);
            return;
        }

        const token = this._cancellable;
        const page = this._page + 1;
        const q = this._query;
        this._loadToken = token;

        if (page === 1)
            this._setStatus(q ? 'Searching…' : 'Loading trending GIFs…');
        else
            this._setStatus('Loading more…');

        try {
            const result = q
                ? await this._client.search(q, page, token)
                : await this._client.trending(page, token);
            if (token.is_cancelled())
                return;

            this._page = page;
            this._hasNext = Boolean(result.has_next);
            this._grid.addItems(Array.isArray(result.data) ? result.data : []);

            if (this._grid.count === 0)
                this._setStatus(q ? `No GIFs found for “${q}”` : 'Nothing trending right now');
            else
                this._setStatus('');
        } catch (e) {
            if (token.is_cancelled())
                return;
            const message = e instanceof KlipyError ? e.userMessage : `Could not reach KLIPY: ${e.message}`;
            this._setStatus(message, true);
            console.warn(`klipy-gifs: ${q ? 'search' : 'trending'} failed: ${e.message}`);
        } finally {
            if (this._loadToken === token)
                this._loadToken = null;
            if (!this._destroyed)
                this._maybeLoadMore();
        }
    }

    _maybeLoadMore() {
        if (!this._hasNext || this._loadToken || !this.menu.isOpen)
            return;
        const adj = this._scroll.vadjustment;
        if (adj.value + adj.page_size >= adj.upper - LOAD_MORE_THRESHOLD_PX)
            this._loadPage();
    }

    _setStatus(text, isError = false) {
        if (this._destroyed)
            return;
        this._status.set_text(text);
        this._status.visible = text !== '';
        if (isError)
            this._status.add_style_class_name('error');
        else
            this._status.remove_style_class_name('error');
    }

    _setFooterText(title) {
        if (this._destroyed)
            return;
        this._footerLabel.set_text(title ? `${title}  ·  Powered by KLIPY` : 'Powered by KLIPY');
    }

    /**
     * @param {number} index grid index
     * @param {number} button 1 = left, 2 = middle, 3 = right
     */
    async _onItemActivated(index, button) {
        const item = this._grid.itemAt(index);
        if (!item)
            return;

        const quality = this._settings.get_string('copy-quality');
        const sizes = quality === 'sm' ? ['sm', 'md', 'hd'] : quality === 'md' ? ['md', 'hd', 'sm'] : ['hd', 'md', 'sm'];
        const url = pickUrl(item, sizes, ['gif']) ?? pickUrl(item, ['hd', 'md', 'sm', 'xs'], ['webp', 'mp4']);
        if (!url) {
            this._setStatus('This item has no copyable GIF', true);
            return;
        }

        const copyImage = (this._settings.get_string('copy-mode') === 'image') !== (button === 3);
        const query = this._query;
        const closeAfter = this._settings.get_boolean('close-on-copy');

        this._client.registerShare(item.slug, query);

        if (!copyImage) {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, url);
            this._notify('GIF link copied');
            if (closeAfter)
                this.menu.close();
            return;
        }

        this._setStatus('Copying GIF…');
        try {
            const bytes = await this._client.fetchBytes(url, null);
            if (this._destroyed)
                return;
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/gif', bytes);
            this._notify('GIF copied');
            if (closeAfter)
                this.menu.close();
            else
                this._setStatus('');
        } catch (e) {
            this._setStatus(`Could not download the GIF: ${e.message}`, true);
        }
    }

    _notify(text) {
        if (this._destroyed || !this._settings.get_boolean('show-osd'))
            return;
        const osd = Main.osdWindowManager;
        if (osd.show.length >= 5) {
            // GNOME <= 50: show(monitorIndex, icon, label, level, maxLevel)
            osd.show(-1, this._gicon, text, null, null);
        } else {
            // GNOME 51+: show(icon, label, levels[]) with one entry per monitor
            osd.show(this._gicon, text, Main.layoutManager.monitors.map(() => ({})));
        }
    }

    _onDestroy() {
        this._destroyed = true;
        this._cancelPending();
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = 0;
        }
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = 0;
        }
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        this._settings = null;
        this._client = null;
        this._extension = null;
    }
});
