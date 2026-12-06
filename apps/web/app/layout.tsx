import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { ToastProvider } from "@/components/ui/Toast";

// One readable typeface throughout the web workspace.
const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Neusaat Avenza",
  icons: {
    icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/brand/avenza-mark.png", type: "image/png" }],
    apple: "/brand/apple-touch-icon.png",
  },
  description:
    "Field force and HR software for Indian pharma companies.",
};

export const viewport: Viewport = {
  themeColor: "#f9fafb",
  width: "device-width",
  initialScale: 1,
};


const themeScript = `
(function(){try{
var p=localStorage.getItem('pr_theme')||'light';
var d=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.classList.toggle('dark',d);
var m=document.querySelector('meta[name="theme-color"]');
if(m)m.setAttribute('content',d?'#030712':'#f9fafb');
}catch(e){}})();
`.trim();

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={inter.variable}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <a className="pr-skip-link" href="#main-content">
          Skip to main content
        </a>
        <ThemeProvider>
          <MotionProvider>
            <QueryProvider>
              <ToastProvider>{children}</ToastProvider>
            </QueryProvider>
          </MotionProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
