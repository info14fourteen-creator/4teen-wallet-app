import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useI18n } from '../i18n';
import { formatOperationSun, operationFeeBreakdown, type OperationFeeApproval } from '../services/wallet/operation-fee';

export function OperationFeeDetails({ plan, nativeFeeSun, rowStyle, labelStyle, valueStyle }: {
  plan: OperationFeeApproval | null | undefined;
  nativeFeeSun?: number | null;
  rowStyle: StyleProp<ViewStyle>;
  labelStyle: StyleProp<TextStyle>;
  valueStyle: StyleProp<TextStyle>;
}) {
  const { t } = useI18n();
  if (!plan && nativeFeeSun == null) return null;
  const { rentalSun, networkSun, limitSun } = plan ? operationFeeBreakdown(plan) : {
    rentalSun: 0, networkSun: nativeFeeSun!, limitSun: nativeFeeSun!,
  };
  return <>
    <View style={rowStyle}>
      <Text style={[labelStyle, { flex: 1 }]}>{t('Resource rental')}</Text>
      <Text style={valueStyle}>{rentalSun > 0 ? `${formatOperationSun(rentalSun)} TRX` : '—'}</Text>
    </View>
    <View style={rowStyle}>
      <Text style={[labelStyle, { flex: 1 }]}>{t('Estimated network fee')}</Text>
      <Text style={valueStyle}>{formatOperationSun(networkSun)} TRX</Text>
    </View>
    <View style={rowStyle}>
      <Text style={[labelStyle, { flex: 1 }]}>{t('Spending limit (not a fee)')}</Text>
      <Text style={valueStyle}>{formatOperationSun(limitSun)} TRX</Text>
    </View>
  </>;
}
