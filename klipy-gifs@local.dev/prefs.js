// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences window (libadwaita).

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PARTNER_PANEL_URL = 'https://partner.klipy.com/api-keys';

/**
 * Bind a string GSetting with a fixed set of values to an Adw.ComboRow.
 *
 * @param {Adw.ComboRow} row
 * @param {Gio.Settings} settings
 * @param {string} key
 * @param {Array<[string, string]>} choices [value, label] pairs
 */
function bindCombo(row, settings, key, choices) {
    row.model = Gtk.StringList.new(choices.map(([, label]) => label));
    const values = choices.map(([value]) => value);

    const sync = () => {
        const index = values.indexOf(settings.get_string(key));
        row.selected = index >= 0 ? index : 0;
    };
    sync();

    row.connect('notify::selected', () => {
        const value = values[row.selected];
        if (value !== undefined && value !== settings.get_string(key))
            settings.set_string(key, value);
    });
    settings.connect(`changed::${key}`, sync);
}

function spinRow(title, subtitle, settings, key, min, max, step = 1) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.title = title;
    if (subtitle)
        row.subtitle = subtitle;
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function switchRow(title, subtitle, settings, key) {
    const row = new Adw.SwitchRow({title, subtitle: subtitle ?? null});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export default class KlipyGifsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(600, 720);
        window.search_enabled = true;

        window.add(this._buildGeneralPage(window, settings));
        window.add(this._buildAppearancePage(settings));
    }

    _buildGeneralPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });

        // --- Account -------------------------------------------------------
        const account = new Adw.PreferencesGroup({
            title: 'KLIPY account',
            description: 'The extension talks directly to api.klipy.com with your own key. ' +
                'Test keys allow 100 requests per hour; request production access in the Partner Panel when you need more.',
        });

        const keyRow = new Adw.PasswordEntryRow({title: 'API key'});
        settings.bind('api-key', keyRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        account.add(keyRow);

        const linkRow = new Adw.ActionRow({
            title: 'Get an API key',
            subtitle: 'Opens the KLIPY Partner Panel in your browser',
            activatable: true,
        });
        linkRow.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        linkRow.connect('activated', () => {
            new Gtk.UriLauncher({uri: PARTNER_PANEL_URL}).launch(window, null, null);
        });
        account.add(linkRow);

        const localeRow = new Adw.EntryRow({title: 'Country code (leave empty for automatic)'});
        settings.bind('locale', localeRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        account.add(localeRow);

        const filterRow = new Adw.ComboRow({
            title: 'Content filter',
            subtitle: 'KLIPY safety level for search and trending results',
        });
        bindCombo(filterRow, settings, 'content-filter', [
            ['off', 'Off'],
            ['low', 'Low'],
            ['medium', 'Medium'],
            ['high', 'High'],
        ]);
        account.add(filterRow);

        const resetIdRow = new Adw.ActionRow({
            title: 'Reset anonymous id',
            subtitle: 'KLIPY uses a random id to personalise trending results. Generate a new one.',
            activatable: true,
        });
        resetIdRow.add_suffix(new Gtk.Image({icon_name: 'view-refresh-symbolic'}));
        resetIdRow.connect('activated', () => {
            settings.set_string('customer-id', GLib.uuid_string_random());
            window.add_toast(new Adw.Toast({title: 'New anonymous id generated'}));
        });
        account.add(resetIdRow);
        page.add(account);

        // --- Copying -------------------------------------------------------
        const copying = new Adw.PreferencesGroup({
            title: 'Copying',
            description: 'Left click copies with the mode below; right click does the other one.',
        });

        const modeRow = new Adw.ComboRow({title: 'Left click copies'});
        bindCombo(modeRow, settings, 'copy-mode', [
            ['url', 'GIF link (text, unfurls in most chat apps)'],
            ['image', 'GIF image (image/gif data)'],
        ]);
        copying.add(modeRow);

        const qualityRow = new Adw.ComboRow({title: 'Quality'});
        bindCombo(qualityRow, settings, 'copy-quality', [
            ['hd', 'HD'],
            ['md', 'Medium'],
            ['sm', 'Small'],
        ]);
        copying.add(qualityRow);

        copying.add(switchRow('Close the picker after copying', null, settings, 'close-on-copy'));
        copying.add(switchRow('Show an on-screen confirmation', null, settings, 'show-osd'));
        page.add(copying);

        // --- Shortcut ------------------------------------------------------
        const shortcut = new Adw.PreferencesGroup({
            title: 'Keyboard shortcut',
            description: 'Accelerator syntax, e.g. <Super>g or <Ctrl><Alt>g. Leave empty to disable.',
        });
        const shortcutRow = new Adw.EntryRow({
            title: 'Open the GIF picker',
            show_apply_button: true,
        });
        const syncShortcut = () => {
            shortcutRow.text = settings.get_strv('toggle-shortcut')[0] ?? '';
            shortcutRow.remove_css_class('error');
        };
        syncShortcut();
        shortcutRow.connect('apply', () => {
            const text = shortcutRow.text.trim();
            if (text === '') {
                settings.set_strv('toggle-shortcut', []);
                return;
            }
            const [ok, key, mods] = Gtk.accelerator_parse(text);
            if (!ok || key === 0) {
                shortcutRow.add_css_class('error');
                window.add_toast(new Adw.Toast({title: `“${text}” is not a valid shortcut`}));
                return;
            }
            shortcutRow.remove_css_class('error');
            settings.set_strv('toggle-shortcut', [Gtk.accelerator_name(key, mods)]);
        });
        settings.connect('changed::toggle-shortcut', syncShortcut);
        shortcut.add(shortcutRow);
        page.add(shortcut);

        return page;
    }

    _buildAppearancePage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'preferences-desktop-appearance-symbolic',
        });

        const grid = new Adw.PreferencesGroup({title: 'Grid'});
        grid.add(spinRow('Columns', null, settings, 'grid-columns', 2, 6));
        grid.add(spinRow('Visible rows', 'More rows are reached by scrolling', settings, 'grid-rows', 2, 6));
        grid.add(spinRow('Thumbnail size', 'Pixels per cell', settings, 'thumbnail-size', 90, 240, 10));
        grid.add(spinRow('GIFs per page', 'Fetched from KLIPY per scroll', settings, 'per-page', 8, 50));
        page.add(grid);

        const previews = new Adw.PreferencesGroup({
            title: 'Previews',
            description: 'Animating every preview looks best but uses more memory and bandwidth while the picker is open.',
        });
        const animateRow = new Adw.ComboRow({title: 'Animate previews'});
        bindCombo(animateRow, settings, 'animate-previews', [
            ['always', 'Always'],
            ['hover', 'Only under the pointer'],
            ['never', 'Never (still images)'],
        ]);
        previews.add(animateRow);
        page.add(previews);

        return page;
    }
}
