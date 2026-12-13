import type { PortfolioAsset } from '../../services/wallet/portfolio';
import type { SwapTokenMeta } from '../../services/swap/sunio';

type SwapAssetChoice = PortfolioAsset & SwapTokenMeta;

export function buildSwapAssetChoices(input: {
  assets: PortfolioAsset[];
  trc20Assets?: { tokenId: string; tokenDecimal?: number }[];
  trx: { tokenId: string; contract: string; logo: string };
}): SwapAssetChoice[] {
  const { assets, trc20Assets = [], trx } = input;
  const trc20Map = new Map(trc20Assets.map((asset) => [asset.tokenId, asset]));

  return assets.map((asset) => {
    if (asset.id === trx.tokenId) {
      return {
        ...asset,
        tokenId: trx.tokenId,
        symbol: 'TRX',
        name: 'TRX',
        address: trx.contract,
        decimals: 6,
        logo: asset.logo || trx.logo,
        isNative: true,
        balance: asset.amount,
      };
    }

    const token = trc20Map.get(asset.id);
    return {
      ...asset,
      tokenId: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      address: token?.tokenId || asset.id,
      decimals: asset.decimals ?? token?.tokenDecimal ?? 6,
      logo: asset.logo,
      isNative: false,
      balance: asset.amount,
    };
  });
}
