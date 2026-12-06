import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useI18n } from '../i18n';
import { formatOperationSun, operationFeeReview, type OperationFeeApproval } from '../services/wallet/operation-fee';

export function OperationFeeDetails({ plan, nativeFeeSun, rowStyle, labelStyle, valueStyle }: {
  plan: OperationFeeApproval | null | undefined;
  nativeFeeSun?: number | null;
  rowStyle: StyleProp<ViewStyle>;
  labelStyle: StyleProp<TextStyle>;
  valueStyle: StyleProp<TextStyle>;
}) {
  const { t } = useI18n();
  if (!plan && nativeFeeSun == null) return null;
  const { rentalTotalSun, burnEstimateSun } = plan ? operationFeeReview(plan) : {
    rentalTotalSun: null, burnEstimateSun: nativeFeeSun ?? null
  };
  const rows = [
    rentalTotalSun === null ? null : { title: 'Resource rental', fee: rentalTotalSun },
    plan?.rentalFallbackSun ? { title: 'Maximum extra network fee after rental', fee: plan.rentalFallbackSun } : null,
    burnEstimateSun === null ? null : { title: 'Estimated network fee', fee: burnEstimateSun }
  ];
  return <>{rows.map(row => row && <View key={row.title} style={rowStyle}>
    <Text style={[labelStyle, { flex: 1 }]}>{t(row.title)}</Text>
    <Text style={valueStyle}>{formatOperationSun(row.fee)} TRX</Text>
  </View>)}</>;
}
