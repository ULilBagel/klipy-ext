// SPDX-License-Identifier: GPL-3.0-or-later
// Thin async wrapper over the KLIPY GIF REST API (https://docs.klipy.com).
//
// All requests go straight from the user's machine to api.klipy.com and the
// static.klipy.com CDN, as KLIPY's integration terms require. Nothing is
// cached on disk.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {systemLocale} from './utils.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const USER_AGENT = 'klipy-gifs-gnome-shell/0.1 (+https://github.com/)';
const TIMEOUT_SECONDS = 20;

export class KlipyError extends Error {
    /**
     * @param {string} message
     * @param {number} status HTTP status (0 when not an HTTP error)
     */
    constructor(message, status = 0) {
        super(message);
        this.name = 'KlipyError';
        this.status = status;
    }

    /** A short, user-facing explanation. */
    get userMessage() {
        switch (this.status) {
        case 401:
        case 403:
            return 'KLIPY rejected the API key. Check it in the extension settings.';
        case 404:
            return 'KLIPY endpoint not found. Is the API key correct?';
        case 429:
            return 'KLIPY rate limit reached. Test keys allow 100 requests per hour.';
        default:
            return this.message;
        }
    }
}

export class KlipyClient {
    /**
     * @param {Gio.Settings} settings The extension settings
     */
    constructor(settings) {
        this._settings = settings;
        this._session = new Soup.Session({
            user_agent: USER_AGENT,
            timeout: TIMEOUT_SECONDS,
        });
    }

    destroy() {
        this._session?.abort();
        this._session = null;
        this._settings = null;
    }

    /** True when an API key is configured. */
    get hasApiKey() {
        return this._settings.get_string('api-key').trim() !== '';
    }

    /**
     * Fetch trending GIFs.
     *
     * @param {number} page 1-based page number
     * @param {Gio.Cancellable} [cancellable]
     * @returns {Promise<{data: object[], has_next: boolean, current_page: number}>}
     */
    trending(page, cancellable = null) {
        return this._getJson('gifs/trending', {
            page,
            per_page: this._settings.get_int('per-page'),
            customer_id: this._settings.get_string('customer-id'),
            locale: this._locale,
            content_filter: this._settings.get_string('content-filter'),
        }, cancellable);
    }

    /**
     * Search GIFs.
     *
     * @param {string} q search query
     * @param {number} page 1-based page number
     * @param {Gio.Cancellable} [cancellable]
     * @returns {Promise<{data: object[], has_next: boolean, current_page: number}>}
     */
    search(q, page, cancellable = null) {
        return this._getJson('gifs/search', {
            q,
            page,
            per_page: Math.max(8, this._settings.get_int('per-page')),
            customer_id: this._settings.get_string('customer-id'),
            locale: this._locale,
            content_filter: this._settings.get_string('content-filter'),
        }, cancellable);
    }

    /**
     * Tell KLIPY a GIF was shared (improves their ranking). Errors are
     * swallowed: analytics must never break the user's flow.
     *
     * @param {string} slug
     * @param {string} q the query that led to the share ('' for trending)
     */
    async registerShare(slug, q) {
        if (!slug || !this._session)
            return;
        try {
            const message = Soup.Message.new('POST', this._url(`gifs/share/${encodeURIComponent(slug)}`, {}));
            const body = JSON.stringify({
                customer_id: this._settings.get_string('customer-id'),
                q: q ?? '',
            });
            message.set_request_body_from_bytes('application/json',
                new GLib.Bytes(new TextEncoder().encode(body)));
            await this._session.send_and_read_async(message, GLib.PRIORITY_LOW, null);
        } catch (e) {
            console.debug(`klipy-gifs: share trigger failed: ${e.message}`);
        }
    }

    /**
     * Download raw bytes (used for thumbnails and for copying GIF data).
     *
     * @param {string} url
     * @param {Gio.Cancellable} [cancellable]
     * @returns {Promise<GLib.Bytes>}
     */
    async fetchBytes(url, cancellable = null) {
        if (!this._session)
            throw new KlipyError('Client destroyed');
        const message = Soup.Message.new('GET', url);
        if (!message)
            throw new KlipyError(`Invalid URL: ${url}`);
        const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
        const status = message.get_status();
        if (status !== Soup.Status.OK)
            throw new KlipyError(`HTTP ${status} ${message.get_reason_phrase() ?? ''}`.trim(), status);
        return bytes;
    }

    get _locale() {
        const configured = this._settings.get_string('locale').trim().toLowerCase();
        return configured || systemLocale() || '';
    }

    _url(path, params) {
        const base = this._settings.get_string('api-base-url').replace(/\/+$/, '');
        const key = encodeURIComponent(this._settings.get_string('api-key').trim());
        const query = Object.entries(params)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => `${GLib.Uri.escape_string(k, null, false)}=${GLib.Uri.escape_string(String(v), null, false)}`)
            .join('&');
        return `${base}/api/v1/${key}/${path}${query ? `?${query}` : ''}`;
    }

    async _getJson(path, params, cancellable) {
        if (!this.hasApiKey)
            throw new KlipyError('No KLIPY API key configured');
        const bytes = await this.fetchBytes(this._url(path, params), cancellable);
        let json;
        try {
            json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
        } catch (e) {
            throw new KlipyError('KLIPY returned invalid JSON');
        }
        if (!json?.result)
            throw new KlipyError(json?.message ?? 'KLIPY reported an error');
        return json.data ?? {data: [], has_next: false};
    }
}
