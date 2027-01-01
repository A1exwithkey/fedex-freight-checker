import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { APP_VERSION } from "../lib/app-release";
import "./globals.css";

export const metadata: Metadata = {
  title: `运费核价助手 ${APP_VERSION}`,
  description: "内部运费快速预估工具 · FedEx & DHL 同屏核价"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
