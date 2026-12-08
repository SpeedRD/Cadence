import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CURRENCIES } from "@/lib/currency";
import type { Dictionary } from "@/lib/i18n";

export interface Option {
  id: string;
  name: string;
  color?: string | null;
  currency?: string;
  /** An account with the bank's weekly transfer tax on (Account.transferTaxEnabled): its forms offer "Taxed transfer". */
  transferTaxEnabled?: boolean;
}

export function AccountSelect({
  id,
  name,
  accounts,
  defaultValue,
  value,
  placeholder,
  common,
  onValueChange,
}: {
  /** Lets a <Field htmlFor> label the trigger button. */
  id?: string;
  name: string;
  accounts: Option[];
  defaultValue?: string;
  /** For a caller that also sets the selection itself (the transaction dialog's reimbursement prefill); wins over defaultValue. */
  value?: string;
  placeholder?: string;
  common: Pick<Dictionary["common"], "pickAnAccount" | "pickACategory" | "noCategory">;
  /** For a caller that keeps its own state (the Afford calculator); the form dialogs read the FormData instead. */
  onValueChange?: (value: string) => void;
}) {
  return (
    <Select name={name} defaultValue={defaultValue} value={value} onValueChange={onValueChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={placeholder ?? common.pickAnAccount} />
      </SelectTrigger>
      <SelectContent>
        {accounts.map((account) => (
          <SelectItem key={account.id} value={account.id}>
            {account.name}
            {account.currency ? (
              <span className="ml-1.5 text-muted-foreground">{account.currency}</span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function GoalSelect({
  id,
  name,
  goals,
  defaultValue,
  common,
}: {
  id?: string;
  name: string;
  goals: Option[];
  defaultValue?: string;
  common: Pick<Dictionary["common"], "pickAGoal">;
}) {
  return (
    <Select name={name} defaultValue={defaultValue}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={common.pickAGoal} />
      </SelectTrigger>
      <SelectContent>
        {goals.map((goal) => (
          <SelectItem key={goal.id} value={goal.id}>
            {goal.name}
            {goal.currency ? (
              <span className="ml-1.5 text-muted-foreground">{goal.currency}</span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CategorySelect({
  id,
  name,
  categories,
  defaultValue,
  value,
  includeNone = true,
  common,
  onValueChange,
}: {
  id?: string;
  name: string;
  categories: Option[];
  defaultValue?: string;
  /** Wins over defaultValue - see AccountSelect. */
  value?: string;
  includeNone?: boolean;
  common: Pick<Dictionary["common"], "pickAnAccount" | "pickACategory" | "noCategory">;
  onValueChange?: (value: string) => void;
}) {
  return (
    <Select
      name={name}
      defaultValue={defaultValue ?? (includeNone ? "none" : undefined)}
      value={value}
      onValueChange={onValueChange}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={common.pickACategory} />
      </SelectTrigger>
      <SelectContent>
        {includeNone ? <SelectItem value="none">{common.noCategory}</SelectItem> : null}
        {categories.map((category) => (
          <SelectItem key={category.id} value={category.id}>
            {/* Inline-block with its own margin: the select's value and item
                text are inline content (they truncate), not a flex row. */}
            <span
              className="mr-1.5 inline-block size-2 rounded-full align-[-1px]"
              style={{ backgroundColor: category.color ?? "var(--muted-foreground)" }}
            />
            {category.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CurrencySelect({
  id,
  name,
  defaultValue,
  value,
  onValueChange,
}: {
  id?: string;
  name: string;
  defaultValue?: string;
  /** Controlled: the form decides the currency shown (the transaction form follows its account's until the user picks one). */
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <Select
      name={name}
      {...(value === undefined ? { defaultValue: defaultValue ?? CURRENCIES[0] } : { value })}
      onValueChange={onValueChange}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {CURRENCIES.map((code) => (
          <SelectItem key={code} value={code}>
            {code}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function EnumSelect({
  id,
  name,
  options,
  labels,
  defaultValue,
  value,
  placeholder,
  onValueChange,
}: {
  id?: string;
  name: string;
  options: readonly string[];
  labels: Record<string, string>;
  defaultValue?: string;
  /** Controlled: for a caller that resets the selection itself (the Afford calculator's reset); wins over defaultValue. */
  value?: string;
  placeholder?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <Select name={name} defaultValue={defaultValue} value={value} onValueChange={onValueChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {labels[option] ?? option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
