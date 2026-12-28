export const metadata = {
  title: 'ساحة النجوم VIP',
  description: 'لعبة بث تيك توك مباشرة للآيفون'
};

export default function RootLayout({ children }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
