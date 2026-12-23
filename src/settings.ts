import { App, ButtonComponent, ConfirmationModal, PluginSettingTab, Setting, SettingDefinitionItem, SettingGroupItem, TextAreaComponent, TextComponent, TFolder, normalizePath } from "obsidian";
import InstapaperPlugin from "./main";
import type { InstapaperAccount, InstapaperDeviceAuthorization } from "./api";
import type { SyncNotesOptions } from "./notes";
import { pollDeviceAuthorization } from "./oauth";

export interface FrontmatterField {
    enabled: boolean;
    propertyName: string;
}

export interface FrontmatterValueField extends FrontmatterField {
    value: string;
}

export interface FrontmatterSettings {
    url: FrontmatterField;
    title: FrontmatterField;
    date: FrontmatterField;
    pubdate: FrontmatterField;
    author: FrontmatterField;
    tags: FrontmatterField;
    source: FrontmatterValueField;
}

// The highlight template used before template customization was introduced.
export const LEGACY_HIGHLIGHT_TEMPLATE = `> {{text}} [↗]({{link}})
{{#note}}

{{note}}
{{/note}}`;

const DEFAULT_HIGHLIGHT_TEMPLATE = `> {{text}} {{blockId}}
{{#note}}

{{note}}
{{/note}}`;

export interface InstapaperPluginSettings {
    account?: InstapaperAccount;
    syncFrequency: number;
    syncOnStart: boolean;
    notesFolder: string;
    notesCursor: number;
    frontmatter: FrontmatterSettings;
    highlightTemplate: string;
    appliedHighlightTemplate?: string;
    backfilledInstapaperUrl?: boolean;
}

// Note! This needs to be kept in sync with the deep merge in loadSettings().
export const DEFAULT_SETTINGS = {
    syncFrequency: 0,
    syncOnStart: true,
    notesFolder: 'Instapaper Notes',
    notesCursor: 0,
    frontmatter: {
        url: { enabled: true, propertyName: 'url' },
        title: { enabled: false, propertyName: 'title' },
        date: { enabled: true, propertyName: 'date' },
        pubdate: { enabled: true, propertyName: 'pubdate' },
        author: { enabled: true, propertyName: 'author' },
        tags: { enabled: true, propertyName: 'tags' },
        source: { enabled: false, propertyName: 'source', value: 'instapaper' },
    },
    highlightTemplate: DEFAULT_HIGHLIGHT_TEMPLATE,
} as const satisfies Partial<InstapaperPluginSettings>

const PROPERTY_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

export class InstapaperSettingTab extends PluginSettingTab {
    plugin: InstapaperPlugin;
    private authorization?: InstapaperDeviceAuthorization;
    private authorizationAbort?: AbortController;
    private authorizationExpiresAt?: number;
    private authorizationCountdown?: number;

    constructor(app: App, plugin: InstapaperPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    getSettingDefinitions(): SettingDefinitionItem[] {
        const connected = () => this.plugin.token !== undefined;

        return [
            {
                name: 'Instapaper account',
                render: (setting) => {
                    this.renderAccount(setting);
                    return () => this.stopAuthorizationCountdown();
                },
            },
            {
                type: 'group',
                heading: 'Sync',
                visible: connected,
                items: [
                    {
                        name: 'Sync frequency',
                        desc: 'The frequency at which Obsidian (when running) will automatically sync your data.',
                        render: (setting) => this.renderSyncFrequency(setting),
                    },
                    {
                        name: 'Sync on start',
                        desc: 'Automatically sync when Obsidian starts or an account is connected.',
                        control: { type: 'toggle', key: 'syncOnStart' },
                    },
                ],
            },
            {
                type: 'group',
                heading: 'Notes',
                visible: connected,
                items: this.notesDefinitions(),
            },
            {
                type: 'group',
                heading: 'Article properties',
                visible: connected,
                items: this.propertyDefinitions(),
            },
        ];
    }

    private renderAccount(setting: Setting) {
        // Rows are reused across update() calls, which don't reset classes.
        setting.settingEl.toggleClass('instapaper-device-authorization', !!this.authorization);

        if (this.plugin.token && this.plugin.settings.account) {
            setting
                .setDesc(`Connected as: ${this.plugin.settings.account.username}`)
                .addButton((button) => {
                    button.setButtonText('Disconnect');
                    button.setTooltip('Disconnect your Instapaper account')
                    button.setDestructive();
                    button.onClick(async () => {
                        await this.plugin.disconnectAccount();
                        this.plugin.notice('Disconnected Instapaper account');
                        this.update();
                    })
                });
        } else if (this.authorization) {
            const authorization = this.authorization;
            const url = authorization.verification_uri_complete ?? authorization.verification_uri;

            setting
                .setDesc(createFragment((fragment) => {
                    fragment.createDiv({ text: 'Confirm that Instapaper shows this code:' });
                    fragment.createEl('code', {
                        cls: 'instapaper-device-code',
                        text: authorization.user_code,
                    });
                    const meta = fragment.createDiv({ cls: 'instapaper-device-meta' });
                    meta.createEl('a', { text: 'Authorize on Instapaper', href: url });
                    meta.appendText(' · ');
                    const countdown = meta.createSpan({ attr: { role: 'timer' } });
                    this.startAuthorizationCountdown(countdown);
                }))
                .addButton((button) => {
                    button.setButtonText('Cancel');
                    button.onClick(() => this.cancelAuthorization());
                });
        } else if (this.authorizationAbort) {
            setting.setDesc('Connecting your account…');
        } else {
            setting
                .setDesc('Connect your Instapaper account')
                .addButton((button) => {
                    button.setButtonText('Connect');
                    button.setTooltip('Connect your Instapaper account')
                    button.setCta();
                    button.onClick(() => { void this.authorize(); });
                });
        }
    }

    private startAuthorizationCountdown(element: HTMLElement): void {
        const expiresAt = this.authorizationExpiresAt;
        if (expiresAt == null) return;

        const update = () => {
            const secondsLeft = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
            const minutes = Math.floor(secondsLeft / 60);
            const seconds = String(secondsLeft % 60).padStart(2, '0');
            element.setText(`Code expires in ${minutes}:${seconds}`);

            if (secondsLeft === 0 && this.authorization) {
                this.plugin.notice('Instapaper authorization expired');
                this.cancelAuthorization();
            }
        };

        update();
        if (this.authorization) this.authorizationCountdown = window.setInterval(update, 1000);
    }

    private stopAuthorizationCountdown(): void {
        if (this.authorizationCountdown != null) window.clearInterval(this.authorizationCountdown);
        this.authorizationCountdown = undefined;
    }

    private async authorize(): Promise<void> {
        const controller = new AbortController();
        this.authorizationAbort?.abort();
        this.authorizationAbort = controller;
        this.update();

        try {
            const authorization = await this.plugin.api.requestDeviceCode();
            if (controller.signal.aborted) return;

            this.authorization = authorization;
            this.authorizationExpiresAt = Date.now() + authorization.expires_in * 1000;
            this.update();
            window.open(authorization.verification_uri_complete ?? authorization.verification_uri);

            const { token, account } = await pollDeviceAuthorization(
                authorization,
                () => this.plugin.api.pollDeviceToken(authorization.device_code),
                controller.signal,
            );
            if (controller.signal.aborted) return;

            this.authorization = undefined;
            this.update();
            await this.plugin.connectAccount(token, account);
            this.plugin.notice(`Connected Instapaper account: ${account.username}`);
        } catch (e) {
            if (!controller.signal.aborted) {
                this.plugin.log('Failed to connect account:', e);
                this.plugin.notice('Failed to connect Instapaper account', e);
            }
        } finally {
            if (this.authorizationAbort === controller) {
                this.stopAuthorizationCountdown();
                this.authorizationAbort = undefined;
                this.authorization = undefined;
                this.authorizationExpiresAt = undefined;
                this.update();
            }
        }
    }

    cancelAuthorization(redisplay = true): void {
        this.stopAuthorizationCountdown();
        this.authorizationAbort?.abort();
        this.authorizationAbort = undefined;
        this.authorization = undefined;
        this.authorizationExpiresAt = undefined;
        if (redisplay) this.update();
    }

    private renderSyncFrequency(setting: Setting) {
        setting
            .addDropdown((dropdown) => {
                dropdown.addOption("0", "Manual");
                dropdown.addOption("60", "Hourly");
                dropdown.addOption("720", "Every 12 hours")
                dropdown.addOption("1440", "Every 24 hours")

                dropdown.setValue(Number(this.plugin.settings.syncFrequency).toString());
                dropdown.onChange(async (value) => {
                    await this.plugin.saveSettings({ syncFrequency: parseInt(value) });
                    this.plugin.updateSyncInterval();
                });
            })
            .addButton((button) => {
                button
                    .setIcon('refresh-cw')
                    .setTooltip('Sync now')
                    .onClick(async () => {
                        button.setDisabled(true);
                        try {
                            const result = await this.plugin.runSync('settings');
                            this.plugin.reportSyncResult(result);
                        } catch (e) {
                            this.plugin.log('Sync failed:', e);
                            this.plugin.notice('Failed to sync with Instapaper', e);
                        } finally {
                            button.setDisabled(false);
                        }
                    });
            });
    }

    private renderNotesFolder(setting: Setting) {
        setting.addText((text) => {
            text.setValue(this.plugin.settings.notesFolder);

            const commit = async () => {
                const previousPath = this.plugin.settings.notesFolder;
                const newPath = normalizePath(text.getValue());
                if (newPath === previousPath) return;

                try {
                    const previousFile = this.app.vault.getAbstractFileByPath(previousPath);
                    if (previousFile instanceof TFolder) {
                        // The vault rename event will save the new path.
                        await this.app.fileManager.renameFile(previousFile, newPath);
                    } else {
                        await this.plugin.saveSettings({ notesFolder: newPath });
                    }
                } catch (e) {
                    this.plugin.log('Failed to rename notes folder:', e);
                    this.plugin.notice('Failed to rename notes folder');
                    text.setValue(this.plugin.settings.notesFolder);
                }
            };

            text.inputEl.addEventListener('change', () => { void commit(); });
            text.inputEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') text.inputEl.blur();
            });
        });
    }

    private notesDefinitions(): SettingGroupItem[] {
        const templateIsApplied = (template: string) =>
            template === this.plugin.settings.appliedHighlightTemplate;

        let updateButton: ButtonComponent;
        const renderTemplate = (setting: Setting) => {
            let textareaComponent: TextAreaComponent;

            setting.descEl.createDiv({ cls: 'setting-item-description' }, (el) => {
                el.appendText('Available variables: ');
                el.createEl('code', { text: '{{text}}' });
                el.appendText(', ');
                el.createEl('code', { text: '{{link}}' });
                el.appendText(', ');
                el.createEl('code', { text: '{{blockId}}' });
                el.appendText(', ');
                el.createEl('code', { text: '{{note}}' });
                el.createEl('br');
                el.appendText('Conditional sections: ');
                el.createEl('code', { text: '{{#note}}...{{/note}}' });
                el.createEl('br');
                const resetLink = el.createEl('a', {
                    text: 'Reset to default',
                    href: '#'
                });
                resetLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    textareaComponent.setValue(DEFAULT_HIGHLIGHT_TEMPLATE);
                    updateButton?.setDisabled(templateIsApplied(DEFAULT_HIGHLIGHT_TEMPLATE));
                    this.plugin.saveSettings({
                        highlightTemplate: DEFAULT_HIGHLIGHT_TEMPLATE
                    }).catch(e => {
                        this.plugin.log('Failed to save template:', e);
                        this.plugin.notice('Failed to save template');
                    });
                });
                el.appendText(' · ');
                el.createEl('a', {
                    text: 'Mustache syntax guide',
                    href: 'https://mustache.github.io/mustache.5.html'
                });
            });
            setting.setClass('instapaper-highlight-template-setting');

            setting.addTextArea((textarea) => {
                textareaComponent = textarea;
                textarea.setValue(this.plugin.settings.highlightTemplate);
                textarea.inputEl.rows = 6;
                textarea.inputEl.addClass('instapaper-highlight-template');
                textarea.inputEl.required = true;
                textarea.onChange(async (value) => {
                    updateButton?.setDisabled(templateIsApplied(value));
                    await this.plugin.saveSettings({
                        highlightTemplate: value
                    });
                });
            });
        };

        const renderUpdate = (setting: Setting) => {
            setting
                .setClass('instapaper-update-action')
                .addButton((button) => {
                    button
                        .setButtonText('Update')
                        .setTooltip('Update highlights in existing notes')
                        .setDisabled(templateIsApplied(this.plugin.settings.highlightTemplate))
                        .onClick(async () => {
                            const updated = await this.updateExistingNotes({
                                syncProperties: false,
                                updateHighlightTemplate: {
                                    from: this.plugin.settings.appliedHighlightTemplate,
                                    to: this.plugin.settings.highlightTemplate,
                                },
                            }, 'Failed to update highlights');
                            if (updated) button.setDisabled(true);
                        });
                    updateButton = button;
                });
        };

        return [
            {
                name: 'Notes folder',
                desc: 'The folder in which your notes and highlights will be synced.',
                render: (setting) => this.renderNotesFolder(setting),
            },
            { name: 'Template', render: renderTemplate },
            {
                name: 'Update existing notes',
                desc: 'Update existing notes to use the current template. Your local edits will be preserved.',
                render: renderUpdate,
            },
        ];
    }

    private propertyDefinitions(): SettingGroupItem[] {
        const addField = (
            name: string,
            description: string,
            fieldKey: keyof FrontmatterSettings,
        ): SettingGroupItem => ({
            name,
            desc: description,
            render: (setting) => {
                const config = this.plugin.settings.frontmatter[fieldKey];
                const placeholder = DEFAULT_SETTINGS.frontmatter?.[fieldKey]?.propertyName ?? '';

                let propertyNameText: TextComponent;
                setting.addText((text) => {
                    propertyNameText = text;
                    text.inputEl.addClass('instapaper-property-name');
                    text.setPlaceholder(placeholder);
                    text.setValue(config.propertyName);
                    text.setDisabled(!config.enabled);

                    // Check while typing, but save only the finished name so
                    // that a partial one is never stored.
                    text.onChange(() => { validate(); });
                    text.inputEl.addEventListener('change', () => {
                        if (!validate()) return;
                        config.propertyName = text.getValue().trim();
                        void this.plugin.saveSettings({
                            frontmatter: this.plugin.settings.frontmatter
                        });
                    });
                });

                const validate = () => {
                    const valid = !config.enabled
                        || PROPERTY_NAME_PATTERN.test(propertyNameText.getValue().trim());
                    setting.setErrorMessage(valid ? null :
                        'Start with a letter or underscore, then use letters, numbers, underscores, or hyphens.');
                    return valid;
                };
                validate();

                let valueText: TextComponent | undefined;
                if ('value' in this.plugin.settings.frontmatter[fieldKey]) {
                    setting.addText((text) => {
                        valueText = text;
                        const valueConfig = this.plugin.settings.frontmatter[fieldKey] as FrontmatterValueField;
                        text.setPlaceholder('Value');
                        text.setValue(valueConfig.value);
                        text.setDisabled(!config.enabled);
                        text.onChange(async (value) => {
                            valueConfig.value = value;
                            await this.plugin.saveSettings({
                                frontmatter: this.plugin.settings.frontmatter
                            });
                        });
                    });
                }

                setting.addToggle((toggle) => {
                    toggle.setValue(config.enabled);
                    toggle.onChange(async (value) => {
                        config.enabled = value;
                        // Discard any rejected name before hiding its error.
                        if (!value) propertyNameText.setValue(config.propertyName);
                        propertyNameText.setDisabled(!value);
                        valueText?.setDisabled(!value);
                        validate();
                        await this.plugin.saveSettings({
                            frontmatter: this.plugin.settings.frontmatter
                        });
                    });
                });
            },
        });

        return [
            addField("Title", "The article's title", "title"),
            addField("Author", "The article's author", "author"),
            addField("URL", "The article's URL", "url"),
            addField("Publish date", "When the article was published", "pubdate"),
            addField("Saved date", "When you saved the article to Instapaper", "date"),
            addField("Tags", "Tags from Instapaper", "tags"),
            addField("Source", 'A static value (e.g., "instapaper")', "source"),
            {
                name: 'Update existing notes',
                desc: 'Update existing notes to use these properties.',
                render: (setting) => {
                    setting
                        .setClass('instapaper-update-action')
                        .addButton((button) => {
                            button
                                .setButtonText('Update')
                                .setTooltip('Update existing notes from Instapaper')
                                .onClick(() => this.confirmPropertyUpdate());
                        });
                },
            },
        ];
    }

    private confirmPropertyUpdate() {
        let removeDisabledProperties = false;

        new ConfirmationModal(this.app)
            .setTitle('Update existing notes?')
            .setContent('If an article is missing a value, such as an author, that property will be removed from its note.')
            .addCheckbox('Remove disabled properties', (value) => {
                removeDisabledProperties = value;
            })
            .addButton((button) => {
                button
                    .setButtonText('Update')
                    .setCta()
                    .onClick(() => {
                        void this.updateExistingNotes({ removeDisabledProperties }, 'Failed to sync with Instapaper');
                    });
            })
            .addCancelButton()
            .open();
    }

    /** Re-apply settings to notes that already exist. */
    private async updateExistingNotes(options: SyncNotesOptions, failureMessage: string): Promise<boolean> {
        try {
            await this.plugin.runSync('settings',
                { resync: true, saveCursor: false },
                { createFiles: false, syncHighlights: false, ...options });
            this.plugin.notice('Updated Instapaper notes');
            return true;
        } catch (e) {
            this.plugin.log('Sync failed:', e);
            this.plugin.notice(failureMessage, e);
            return false;
        }
    }
}
