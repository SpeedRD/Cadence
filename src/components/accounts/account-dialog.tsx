"use client";

import { useState } from "react";

import { Field } from "@/components/form/field";
import { FormDialog } from "@/components/form/form-dialog";
import { CategorySelect, CurrencySelect, EnumSelect } from "@/components/form/selects";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getDictionary, type Locale } from "@/lib/i18n";
import { ACCOUNT_TYPES } from "@/lib/labels";
import {
  DEFAULT_TRANSFER_TAX_CATEGORY,
  DEFAULT_TRANSFER_TAX_DESCRIPTION,
  DEFAULT_TRANSFER_TAX_RATE,
  type TransferTaxSetting,
} from "@/lib/transfer-tax";
import { saveAccountAction } from "@/server/actions/accounts";

export interface AccountFormValues {
  id?: string;
  name?: string;
  currency?: string;
  type?: string;
  /** The bank's weekly transfer tax on the account (src/lib/transfer-tax.ts); absent on a new account. */
  transferTax?: TransferTaxSetting;
}

export function AccountDialog({
  values,
  trigger,
  open,
  onOpenChange,
  locale,
  categories,
}: {
  values: AccountFormValues;
  trigger?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  locale: Locale;
  /** Expense categories the transfer tax can be filed under. Absent hides the setting. */
  categories?: { id: string; name: string }[];
}) {
  const t = getDictionary(locale).accounts;
  const common = getDictionary(locale).common;
  const editing = Boolean(values.id);
  const [taxEnabled, setTaxEnabled] = useState(values.transferTax?.enabled ?? false);
  // A setting never saved files the charge under Bills when that category exists.
  const defaultCategory =
    values.transferTax?.categoryId ??
    (values.transferTax ? null : categories?.find((category) => category.name === DEFAULT_TRANSFER_TAX_CATEGORY)?.id ?? null);

  return (
    <FormDialog
      title={editing ? t.editAccount : t.newAccountTitle}
      action={saveAccountAction}
      submitLabel={editing ? t.saveChanges : t.addAccount}
      cancelLabel={common.cancel}
      savedMessage={editing ? t.accountUpdated : t.accountAdded}
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
    >
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}

      <Field label={common.name} htmlFor="account-name">
        <Input
          id="account-name"
          name="name"
          defaultValue={values.name ?? ""}
          placeholder={t.namePlaceholder}
          required
        />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={common.type} htmlFor="account-type">
          <EnumSelect
            id="account-type"
            name="type"
            options={ACCOUNT_TYPES}
            labels={common.accountTypeLabels}
            defaultValue={values.type ?? "CHECKING"}
          />
        </Field>
        <Field label={common.currency} htmlFor="account-currency">
          <CurrencySelect id="account-currency" name="currency" defaultValue={values.currency} />
        </Field>
      </div>

      {/* The bank's weekly transfer tax (src/lib/transfer-tax.ts). Off by
          default; the hidden field says this form offered it, so the action
          writes the switch as set. The rate, category and description stay
          in the form while it is off, keeping what was saved. */}
      {categories ? (
        <div className="grid gap-2.5 rounded-lg border border-border/70 p-3" data-transfer-tax-setting>
          <input type="hidden" name="transferTaxEnabled" value={taxEnabled ? "true" : "false"} />
          <label className="flex items-center gap-2.5 text-sm font-medium">
            <Switch checked={taxEnabled} onCheckedChange={setTaxEnabled} />
            {t.transferTaxLabel}
          </label>
          <p className="text-xs text-muted-foreground">{t.transferTaxHint}</p>
          <div className={taxEnabled ? "grid gap-3" : "hidden"}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.transferTaxRateLabel} htmlFor="account-transfer-tax-rate">
                <Input
                  id="account-transfer-tax-rate"
                  name="transferTaxRate"
                  inputMode="decimal"
                  defaultValue={String(values.transferTax?.rate ?? DEFAULT_TRANSFER_TAX_RATE)}
                />
              </Field>
              <Field label={t.transferTaxCategoryLabel} htmlFor="account-transfer-tax-category">
                <CategorySelect
                  id="account-transfer-tax-category"
                  name="transferTaxCategoryId"
                  categories={categories}
                  defaultValue={defaultCategory ?? "none"}
                  common={common}
                />
              </Field>
            </div>
            <Field label={t.transferTaxDescriptionLabel} htmlFor="account-transfer-tax-description">
              <Input
                id="account-transfer-tax-description"
                name="transferTaxDescription"
                defaultValue={values.transferTax?.description ?? DEFAULT_TRANSFER_TAX_DESCRIPTION}
                maxLength={80}
              />
            </Field>
            <p className="text-xs text-muted-foreground">{t.transferTaxSchedule}</p>
          </div>
        </div>
      ) : null}
    </FormDialog>
  );
}
