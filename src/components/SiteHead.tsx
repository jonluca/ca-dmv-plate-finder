import Head from "next/head";
import { memo } from "react";

export const siteName = "California Plate Finder";
const url = "https://www.californiaplatefinder.com/";
const title = "California License Plate Availability Checker & Ideas";
const description =
  "Check personalized license plate availability with the California DMV. Generate ideas or enter your own list and preview a black and gold 1960s Legacy plate.";
const image = `${url}plate-preview.png`;
const imageAlt = "A black and gold California SUNSET plate against an illustration of the Pacific coast.";
const site = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: siteName,
  url,
  description,
  inLanguage: "en-US",
});

export const SiteHead = memo(function SiteHead() {
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      <link rel="preload" href="/coast.svg" as="image" fetchPriority="high" />
      <meta name="robots" content="max-image-preview:large" />
      <script type="application/ld+json">{site}</script>

      <meta property="og:type" content="website" />
      <meta property="og:site_name" content={siteName} />
      <meta property="og:locale" content="en_US" />
      <meta property="og:url" content={url} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={image} />
      <meta property="og:image:type" content="image/png" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={imageAlt} />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={image} />
      <meta name="twitter:image:alt" content={imageAlt} />

      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="apple-touch-icon" sizes="192x192" href="/icon-192x192.png" />
      <link rel="manifest" href="/site.webmanifest" />
      <meta name="theme-color" content="#faf9f5" />
    </Head>
  );
});
