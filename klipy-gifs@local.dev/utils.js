// SPDX-License-Identifier: GPL-3.0-or-later
// Small helpers shared by the extension modules.

import GLib from 'gi://GLib';

/**
 * Pick the first media URL available on a KLIPY item for the given sizes
 * and formats, in order of preference.
 *
 * @param {object} item A KLIPY GIF item (has a `file` object)
 * @param {string[]} sizes e.g. ['sm', 'md', 'xs']
 * @param {string[]} formats e.g. ['gif'] or ['jpg']
 * @returns {string|null}
 */
export function pickUrl(item, sizes, formats) {
    const file = item?.file ?? {};
    for (const size of sizes) {
        for (const format of formats) {
            const url = file[size]?.[format]?.url;
            if (typeof url === 'string' && url)
                return url;
        }
    }
    return null;
}

/**
 * Derive a KLIPY locale (ISO 3166 alpha-2 country code, lower case) from the
 * system language, e.g. "en_US.UTF-8" -> "us". Returns null when unknown.
 *
 * @returns {string|null}
 */
export function systemLocale() {
    for (const name of GLib.get_language_names()) {
        const match = /^[a-z]{2,3}[_-]([A-Za-z]{2})\b/.exec(name);
        if (match)
            return match[1].toLowerCase();
    }
    return null;
}

/**
 * Decode a `data:<mime>;base64,...` URI into GLib.Bytes.
 *
 * @param {string} dataUri
 * @returns {GLib.Bytes|null}
 */
export function bytesFromDataUri(dataUri) {
    if (typeof dataUri !== 'string')
        return null;
    const comma = dataUri.indexOf(',');
    if (comma < 0 || !dataUri.slice(0, comma).includes(';base64'))
        return null;
    try {
        return new GLib.Bytes(GLib.base64_decode(dataUri.slice(comma + 1)));
    } catch {
        return null;
    }
}
