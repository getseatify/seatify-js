/** The product of a publishable key. */
export interface Product {
  id: string;

  /** The name of the product, such as "Atlas Server". */
  name: string;

  /** The code of the product, such as "ATLAS". */
  code: string;
}

/** The answer of `LicenseClient.ping`. */
export interface Ping {
  /** The product that the publishable key belongs to. */
  product: Product;

  /** The date that the License API signed the answer. */
  signedAt: Date;
}
