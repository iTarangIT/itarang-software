'use client';

import { isTrontekRole, TRONTEK_HOME } from "@/lib/trontek/accessRules";
import { useEffect, useState } from 'react';
import { Mail, Lock, Loader2, Eye, EyeOff } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { toast } from 'sonner';
import ForgotPasswordModal from '@/components/auth/ForgotPasswordModal';

// Shared by sign-in validation and the forgot-password gate, so the two entry
// points can never disagree about what counts as a valid address.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Hard-navigate (full HTML fetch) instead of router.push so the destination
// page boots with the current build's manifest. Client-side router.push reuses
// the manifest the /login page loaded, which 404s on chunk requests if a
// deploy happened while the user was on the login form.
function navigateTo(path: string): void {
    window.location.assign(path);
}

export default function LoginPage() {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
    const [forgotOpen, setForgotOpen] = useState(false);

    // A39: the dashboard sends a deactivated login back here with ?inactive=1.
    useEffect(() => {
        if (new URLSearchParams(window.location.search).get('inactive') === '1') {
            toast.error('Your account is inactive. Contact your administrator.');
        }
    }, []);

    const validate = (): boolean => {
        const e: { email?: string; password?: string } = {};
        const trimmedEmail = email.trim().toLowerCase();

        if (!trimmedEmail) {
            e.email = 'Email is required';
        } else if (!EMAIL_RE.test(trimmedEmail)) {
            e.email = 'Enter a valid email address';
        }

        if (!password) {
            e.password = 'Password is required';
        } else if (password.length < 6) {
            e.password = 'Password must be at least 6 characters';
        }

        setErrors(e);
        return Object.keys(e).length === 0;
    };

    // The modal shows the address read-only, so it must never open with a blank
    // or malformed one — the user would be staring at an empty chip wondering
    // where the mail went. Gate it here and send them back to the email field.
    const handleForgotPassword = () => {
        const trimmedEmail = email.trim().toLowerCase();

        if (!trimmedEmail) {
            setErrors(prev => ({ ...prev, email: 'Email is required' }));
            toast.error('Enter your email address first, then click "Forgot password?".');
            document.getElementById('email')?.focus();
            return;
        }
        if (!EMAIL_RE.test(trimmedEmail)) {
            setErrors(prev => ({ ...prev, email: 'Enter a valid email address' }));
            toast.error("That email address doesn't look right. Fix it, then click \"Forgot password?\".");
            document.getElementById('email')?.focus();
            return;
        }

        setForgotOpen(true);
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!validate()) return;

        setLoading(true);
        setErrors({});

        try {
            const supabase = createClient();
            const { error } = await supabase.auth.signInWithPassword({
                email: email.trim().toLowerCase(),
                password,
            });

            if (error) {
                console.error('[LOGIN] Supabase login failed:', error.message);
                if (error.message.includes('Invalid login')) {
                    toast.error('Invalid email or password. Please try again.');
                } else if (error.message.includes('Email not confirmed')) {
                    toast.error('Please verify your email before signing in.');
                } else {
                    toast.error(error.message || 'Authentication failed. Please try again.');
                }
                setLoading(false);
                return;
            }

            // Check app-level user record
            const profileRes = await fetch('/api/user/profile', {
                method: 'GET',
                cache: 'no-store',
                credentials: 'include',
            });

            if (!profileRes.ok) {
                toast.error('User profile not found. Contact support.');
                await supabase.auth.signOut();
                setLoading(false);
                return;
            }

            const profileData = await profileRes.json();
            const appUser = profileData?.data;

            if (!appUser) {
                toast.error('User record not found. Contact support.');
                await supabase.auth.signOut();
                setLoading(false);
                return;
            }

            if (!appUser.is_active) {
                toast.error('Your account is inactive. Contact your administrator.');
                await supabase.auth.signOut();
                setLoading(false);
                return;
            }

            // NOTE: the sign-in is recorded server-side, by the /api/user/profile
            // call above — see src/lib/usage/track.ts. It deliberately does NOT
            // happen here: a fire-and-forget fetch issued moments before
            // navigateTo() does window.location.assign is one a browser may drop,
            // and when it does it fails silently.
            toast.success(`Welcome back, ${appUser.name || appUser.email}!`);

            if (appUser.must_change_password) {
                navigateTo('/change-password');
                return;
            }

            if (appUser.role === 'dealer') {
                navigateTo('/dealer-portal');
            } else if (appUser.role === 'scrap_vendor') {
                navigateTo('/vendor-portal');
            } else if (appUser.role === 'refurbisher') {
                navigateTo('/refurbisher-portal');
            } else if (appUser.role === 'admin') {
                navigateTo('/admin');
            } else if (appUser.role === 'ceo') {
                navigateTo('/ceo');
            } else if (appUser.role === 'sales_head') {
                navigateTo('/sales-head');
            } else if (appUser.role === 'business_head') {
                navigateTo('/business-head');
            } else if (appUser.role === 'finance_controller') {
                navigateTo('/finance-controller');
            } else if (appUser.role === 'sales_order_manager') {
                navigateTo('/sales-order-manager');
            } else if (appUser.role === 'inventory_manager') {
                navigateTo('/inventory-manager');
            } else if (appUser.role === 'service_engineer') {
                navigateTo('/service-engineer');
            } else if (appUser.role === 'sales_manager') {
                navigateTo('/sales-manager');
            } else if (appUser.role === 'sales_executive') {
                navigateTo('/sales-executive');
            } else if (appUser.role === 'sales_insight') {
                navigateTo('/sales-insight');
            } else if (appUser.role === 'inside_sales_rep') {
                navigateTo('/inside-sales');
            } else if (appUser.role === 'asm') {
                navigateTo('/asm');
            } else if (appUser.role === 'it') {
                navigateTo('/it');
            } else if (appUser.role === 'operations') {
                navigateTo('/operations');
            } else if (appUser.role === 'partner') {
                navigateTo('/partner');
            } else if (isTrontekRole(appUser.role)) {
                navigateTo(TRONTEK_HOME);
            } else if (['product_head', 'tech_head', 'developer'].includes(appUser.role)) {
                // E-316 — Feature Request module logins.
                navigateTo('/feature-requests');
            } else if (appUser.role === 'monitor') {
                navigateTo('/monitor');
            } else {
                navigateTo('/');
            }
        } catch (err) {
            console.error('[LOGIN] Unexpected error:', err);
            toast.error('Something went wrong. Please check your connection and try again.');
            setLoading(false);
        }
    };

    return (
        <div className="flex min-h-screen bg-white max-md:flex-col max-md:bg-[#cfe8f7]">
            {/* Phones: the picture on top, the form as a sheet under it. */}
            <div className="relative h-[38dvh] min-h-[220px] shrink-0 overflow-hidden bg-gradient-to-b from-[#f1f8fd] to-[#cfe8f7] md:hidden">
                <div className="absolute -bottom-1 left-1/2 aspect-[1000/1147] w-[84%] max-w-[420px] -translate-x-1/2 [clip-path:inset(18%_0_0_0)] [mask-image:linear-gradient(90deg,transparent,#000_9%,#000_91%,transparent)]">
                    <Image src="/rickshaw-login.webp" alt="" fill sizes="84vw" className="object-cover object-bottom" priority />
                </div>
            </div>
            {/* Left Side - Image & Slogan */}
            <div className="hidden lg:flex lg:w-1/2 relative bg-[#F0F8FF] items-center justify-center overflow-hidden">
                <div className="absolute top-12 left-0 right-0 z-10 text-center px-8">
                    <h2 className="text-2xl font-bold text-[#002B49] leading-tight">
                        "Unleash Your Potential with the<br />
                        <span className="text-[#002B49]">Next-Gen E-Rickshaw Battery"</span>
                    </h2>
                </div>
                <div className="relative w-full h-full flex items-end justify-center pb-0">
                    <div className="relative w-[90%] h-[80%]">
                        <Image
                            src="/rickshaw-login.webp"
                            alt="Rickshaw Driver and Battery"
                            fill
                            className="object-contain object-bottom"
                            priority
                        />
                    </div>
                </div>
            </div>

            {/* Right Side - Login Form */}
            <div className="w-full lg:w-1/2 flex flex-col justify-center px-8 sm:px-12 lg:px-24 xl:px-32 bg-white max-md:relative max-md:-mt-6 max-md:flex-1 max-md:justify-start max-md:rounded-t-[28px] max-md:px-6 max-md:pt-7 max-md:pb-8">
                <div className="w-full max-w-sm mx-auto">
                    {/* Brand Logo */}
                    <div className="mb-10 max-md:mb-6">
                        <div className="flex items-center gap-3 mb-6 max-md:mb-3">
                            <Image
                                src="/logo-full.png"
                                alt="iTarang Logo"
                                width={180}
                                height={60}
                                className="h-12 w-auto object-contain"
                            />
                        </div>
                        <h1 className="text-3xl font-bold text-gray-900 mb-2 max-md:text-2xl max-md:mb-1">Welcome to iTarang</h1>
                        <p className="text-sm font-medium text-gray-500 uppercase tracking-wide">EVERY THING EV!</p>
                    </div>

                    <form onSubmit={handleLogin} className="space-y-6">
                        <div>
                            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-2">
                                Email address
                            </label>
                            <div className="relative">
                                <input
                                    id="email"
                                    name="email"
                                    type="email"
                                    required
                                    value={email}
                                    onChange={e => { setEmail(e.target.value); if (errors.email) setErrors(prev => ({ ...prev, email: undefined })); }}
                                    disabled={loading}
                                    className={`w-full px-4 py-3 max-md:py-3.5 max-md:text-base bg-white border rounded-lg text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
                                        errors.email ? 'border-red-400' : 'border-gray-200'
                                    }`}
                                    placeholder="name@company.com"
                                />
                                <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                                    <Mail className="h-5 w-5 text-gray-400" />
                                </div>
                            </div>
                            {errors.email && <p className="mt-1 text-xs text-red-500 font-medium">{errors.email}</p>}
                        </div>

                        <div>
                            <div className="flex items-center justify-between mb-2">
                                <label htmlFor="password" className="block text-sm font-medium text-gray-700">
                                    Password
                                </label>
                                {/* type="button" is MANDATORY — this sits inside
                                    <form onSubmit={handleLogin}>, and a button
                                    without it defaults to type="submit" and
                                    would fire a login attempt instead. */}
                                <button
                                    type="button"
                                    onClick={handleForgotPassword}
                                    disabled={loading}
                                    className="text-sm font-medium text-blue-600 hover:text-blue-500 disabled:opacity-60"
                                >
                                    Forgot password?
                                </button>
                            </div>
                            <div className="relative">
                                <input
                                    id="password"
                                    name="password"
                                    type={showPassword ? 'text' : 'password'}
                                    required
                                    value={password}
                                    onChange={e => { setPassword(e.target.value); if (errors.password) setErrors(prev => ({ ...prev, password: undefined })); }}
                                    disabled={loading}
                                    className={`w-full px-4 py-3 pr-20 max-md:py-3.5 max-md:text-base bg-white border rounded-lg text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
                                        errors.password ? 'border-red-400' : 'border-gray-200'
                                    }`}
                                    placeholder="••••••••"
                                />
                                <div className="absolute inset-y-0 right-0 pr-3 flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="p-1 text-gray-400 hover:text-gray-600 transition-colors"
                                        tabIndex={-1}
                                    >
                                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                                    </button>
                                    <Lock className="h-5 w-5 text-gray-400" />
                                </div>
                            </div>
                            {errors.password && <p className="mt-1 text-xs text-red-500 font-medium">{errors.password}</p>}
                        </div>

                        <div className="pt-2">
                            <button
                                type="submit"
                                disabled={loading}
                                className="w-full flex justify-center items-center gap-2 py-3 max-md:py-4 max-md:text-base px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-[#005596] hover:bg-[#00447a] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                                {loading ? (
                                    <>
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                        <span>Signing in...</span>
                                    </>
                                ) : (
                                    <span>Sign In</span>
                                )}
                            </button>
                        </div>

                        {/* One form, two ways in. The sign-in box above is
                            role-agnostic — a vendor signs in there like anyone
                            else, and the redirect chain sends them to
                            /vendor-portal. What needed saying is where a vendor
                            who has NO account goes: "Create one" led to
                            dealer-onboarding, a six-step KYC wizard for people
                            borrowing money, which is not what a recycler wants. */}
                        <div className="relative py-4">
                            <div className="absolute inset-0 flex items-center">
                                <div className="w-full border-t border-gray-200" />
                            </div>
                            <div className="relative flex justify-center">
                                <span className="bg-white px-2 text-xs font-medium uppercase tracking-wide text-gray-400">
                                    New to iTarang?
                                </span>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <Link
                                href="/dealer-onboarding"
                                className="rounded-lg border border-gray-200 px-3 py-2.5 text-center text-sm font-semibold text-gray-700 hover:bg-gray-50"
                            >
                                Register as a dealer
                                <span className="mt-0.5 block text-[11px] font-normal text-gray-400">
                                    Sell batteries, access finance
                                </span>
                            </Link>
                            <Link
                                href="/vendor-onboarding"
                                className="rounded-lg border border-gray-200 px-3 py-2.5 text-center text-sm font-semibold text-gray-700 hover:bg-gray-50"
                            >
                                Register as a vendor
                                <span className="mt-0.5 block text-[11px] font-normal text-gray-400">
                                    Buy end-of-life battery lots
                                </span>
                            </Link>
                        </div>
                    </form>
                </div>
            </div>

            <ForgotPasswordModal
                open={forgotOpen}
                email={email.trim().toLowerCase()}
                onClose={() => setForgotOpen(false)}
            />
        </div>
    );
}
