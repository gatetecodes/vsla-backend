/**
 * Default message templates. Tenants override them in settings.notificationTemplates, so wording changes need no release.
 * Kinyarwanda wording to be reviewed by RDI before SMS is switched on.
 */
export const DEFAULT_TEMPLATES: Record<string, Record<string, string>> = {
	meeting_receipt: {
		rw: '{group}: inama ya {meeting}. Ubwizigame bwawe: RWF {savings}. Inguzanyo isigaye: RWF {loan}.',
		en: '{group}: meeting {meeting}. Your savings: RWF {savings}. Loan balance: RWF {loan}.',
	},
	installment_due: {
		rw: "{group}: igice cy'inguzanyo cya RWF {amount} kigomba kwishyurwa ku wa {date}.",
		en: '{group}: a loan installment of RWF {amount} is due on {date}.',
	},
};

export function render(template: string, values: Record<string, string | number>): string {
	return template.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ''));
}

export const formatRwf = (n: number) => n.toLocaleString('en-US');
