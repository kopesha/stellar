export interface NetworkConfig {
  horizonUrl: string;
  passphrase: string;
}

export const TESTNET: NetworkConfig = {
  horizonUrl: "https://horizon-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

export const PUBLIC: NetworkConfig = {
  horizonUrl: "https://horizon.stellar.org",
  passphrase: "Public Global Stellar Network ; September 2015",
};
