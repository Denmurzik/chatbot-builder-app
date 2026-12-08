import { zodResolver } from '@hookform/resolvers/zod';
import { Button as GlassButton, Glass } from 'glisse';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { BrandLogo } from '@/components/BrandLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ru } from '@/i18n/ru';

const schema = z.object({
  email: z.string().email(ru.auth.invalidEmail),
  password: z.string().min(8, ru.auth.passwordTooShort),
});

export type AuthFormValues = z.infer<typeof schema>;

interface AuthFormProps {
  title: string;
  description: string;
  submitLabel: string;
  pending: boolean;
  errorMessage?: string;
  onSubmit: (values: AuthFormValues) => void;
  passwordAutoComplete: 'current-password' | 'new-password';
  footer: React.ReactNode;
}

// Общая форма входа и регистрации
export function AuthForm(props: AuthFormProps) {
  const form = useForm<AuthFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-4 py-14 sm:py-8">
      {/* Подложка для преломления Liquid Glass */}
      <div
        data-glisse-backdrop=""
        aria-hidden
        className="lg-auth-backdrop pointer-events-none absolute inset-0"
      >
        <div
          className="absolute -top-24 left-1/4 size-80 rounded-full opacity-50 blur-3xl dark:opacity-35"
          style={{ background: 'radial-gradient(circle, var(--brand), transparent 70%)' }}
        />
        <div
          className="absolute -bottom-28 right-1/4 size-96 rounded-full opacity-40 blur-3xl dark:opacity-30"
          style={{ background: 'radial-gradient(circle, #38BDF8, transparent 70%)' }}
        />
      </div>

      <div className="absolute top-4 right-4 z-10">
        <ThemeToggle surface="glass" size="icon" />
      </div>

      <div className="relative z-10 flex w-full max-w-sm flex-col items-center gap-6">
        <BrandLogo size={32} showWordmark className="text-lg" />
        <Glass
          variant="regular"
          className="w-full p-6"
          style={{ borderRadius: 24 }}
        >
          <div className="mb-5 flex flex-col gap-1.5">
            <h1 className="text-lg leading-none font-semibold tracking-tight">{props.title}</h1>
            <p className="text-sm text-muted-foreground">{props.description}</p>
          </div>
          <div className="flex flex-col gap-4">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(props.onSubmit)} className="flex flex-col gap-4">
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel htmlFor="auth-email">{ru.auth.email}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          id="auth-email"
                          name="email"
                          type="email"
                          autoComplete="email"
                          className="bg-background/75"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel htmlFor="auth-password">{ru.auth.password}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          id="auth-password"
                          name="password"
                          type="password"
                          autoComplete={props.passwordAutoComplete}
                          className="bg-background/75"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {props.errorMessage ? (
                  <p role="alert" className="text-sm text-destructive">
                    {props.errorMessage}
                  </p>
                ) : null}
                <GlassButton
                  type="submit"
                  variant="filled"
                  size="lg"
                  loading={props.pending}
                  className="mt-1 w-full"
                >
                  {props.submitLabel}
                </GlassButton>
              </form>
            </Form>
            <p className="text-center text-sm text-muted-foreground">{props.footer}</p>
          </div>
        </Glass>
      </div>
    </div>
  );
}
