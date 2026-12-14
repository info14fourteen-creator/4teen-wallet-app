import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useI18n } from '../i18n';
import { formatOperationSun, operationFeeRows, type OperationFeeApproval } from '../services/wallet/operation-fee';

export function OperationFeeDetails({ plan, nativeFeeSun, rowStyle, labelStyle, valueStyle }: {
  plan: OperationFeeApproval | null | undefined;
  nativeFeeSun?: number | null;
  rowStyle: StyleProp<ViewStyle>;
  labelStyle: StyleProp<TextStyle>;
  valueStyle: StyleProp<TextStyle>;
}) {
  const { t } = useI18n();
  if (!plan && nativeFeeSun == null) return null;
  const rows = operationFeeRows(plan, nativeFeeSun);
  return <>{rows.map(row => <View key={row.title} style={rowStyle}>
    <Text style={[labelStyle, { flex: 1 }]}>{t(row.title)}</Text>
    <Text style={valueStyle}>{formatOperationSun(row.fee)} TRX</Text>
  </View>)}</>;
}
