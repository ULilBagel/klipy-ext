// SPDX-License-Identifier: GPL-3.0-or-later
// Klipy GIFs — a GIF picker for the GNOME top bar, powered by the KLIPY API.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {KlipyClient} from './klipyClient.js';
import {KlipyIndicator} from './indicator.js';

export default class KlipyGifsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        // KLIPY wants a stable anonymous id per user for personalisation.
        if (!this._settings.get_string('customer-id'))
            this._settings.set_string('customer-id', GLib.uuid_string_random());

        this._client = new KlipyClient(this._settings);
        this._indicator = new KlipyIndicator(this, this._client, this._settings);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        Main.wm.addKeybinding(
            'toggle-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._indicator?.menu.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-shortcut');

        this._indicator?.destroy();
        this._indicator = null;

        this._client?.destroy();
        this._client = null;

        this._settings = null;
    }
}
