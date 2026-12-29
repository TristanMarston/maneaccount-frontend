import { calendarDateToLocal } from '@/lib/date-utils';
import { formatMoney, InvoiceHorse } from '@/lib/invoice';
import type { InvoiceChange, InvoiceEmailKind } from '@/lib/invoice-emails';
import { Body, Container, Head, Heading, Html, Preview, Section, Text, Button, Img, Hr, Link } from '@react-email/components';
import { format } from 'date-fns-tz';
import { Fragment } from 'react/jsx-runtime';

export interface InvoiceEmailProps {
    kind: InvoiceEmailKind;
    braiderName: string;
    showName: string;
    isClient: boolean;
    /** Set when the barn gets a copy about one client only. */
    clientName?: string;
    image?: string;
    thanksMessage: string;
    paymentInformation: { venmo?: string; zelle?: string };
    horses: InvoiceHorse[];
    additionalCharges: { name: string; amount: number; paid: boolean }[];
    totals: { total: number; paid: number; due: number };
    added: InvoiceChange[];
    removed: InvoiceChange[];
}

const headings: Record<InvoiceEmailKind, string> = {
    original: 'Services Completed',
    updated: 'Updated Invoice',
    additional: 'Additional Charges',
    reminder: 'Payment Reminder',
    correction: 'Updated Balance',
};

const PaidTag = ({ paid }: { paid: boolean }) => (paid ? <span style={{ color: '#538475', fontWeight: 'bold' }}> PAID</span> : null);

const formatPhoneNumber = (value: string) => {
    if (!value) return value;
    const phoneNumber = value.replace(/[^\d]/g, '');
    const phoneNumberLength = phoneNumber.length;
    if (phoneNumberLength < 4) return phoneNumber;
    if (phoneNumberLength < 7) {
        return `(${phoneNumber.slice(0, 3)}) ${phoneNumber.slice(3)}`;
    }
    return `(${phoneNumber.slice(0, 3)}) ${phoneNumber.slice(3, 6)}-${phoneNumber.slice(6, 10)}`;
};

export const ManeAccountInvoiceEmail = ({
    kind,
    braiderName,
    showName,
    isClient,
    clientName,
    image,
    thanksMessage,
    paymentInformation,
    horses,
    additionalCharges,
    totals,
    added,
    removed,
}: InvoiceEmailProps) => {
    const intro = {
        original: isClient ? 'has completed braiding services for you at' : 'has completed braiding services for your clients at',
        updated: isClient ? 'has updated your braiding invoice for' : 'has updated the braiding invoice for your clients at',
        additional: isClient ? 'has added charges to your braiding invoice for' : `has added charges for ${clientName ?? 'your horses'} at`,
        reminder: isClient ? 'sent you a reminder about your braiding invoice for' : `sent a payment reminder for ${clientName ?? 'your horses'} at`,
        correction: isClient ? 'has updated what you owe for' : `has updated what ${clientName ?? 'your barn'} owes for`,
    }[kind];
    const preview =
        kind === 'original' ? `Services completed for ${isClient ? horses[0]?.showName : 'your horses'} at ${showName}` : `${headings[kind]} from ${braiderName} for ${showName}`;
    const nothingDue = totals.due === 0;
    // Full invoices lead with the total. Everything else is only about what is still owed.
    const isFullInvoice = kind === 'original' || kind === 'updated';

    return (
        <Html>
            <Head />
            <Preview>{preview}</Preview>
            <Body style={main}>
                <Container style={container}>
                    <Section style={header}>
                        <Img style={imageStyle} src='https://maneaccount.com/maneaccount-logo-white.png'></Img>
                    </Section>

                    <Section style={content}>
                        <Heading style={h1}>{headings[kind]}</Heading>
                        <Img style={{ ...profileImage, border: image ? '2px solid #3f6559' : 'none' }} src={image || 'https://maneaccount.com/email-badge-check.png'}></Img>

                        <Text style={textBlock}>
                            <Text style={{ ...bold, display: 'inline' }}>{braiderName}</Text>
                            <Text style={{ ...normal, display: 'inline' }}>&nbsp;{intro}&nbsp;</Text>
                            <Text style={{ ...bold, display: 'inline' }}>{showName}.</Text>
                        </Text>
                        {kind === 'updated' && (
                            <Text style={notice}>This replaces any earlier invoice you received for this show. Please ignore the previous email and use the invoice below.</Text>
                        )}
                        {kind === 'additional' && isClient && (
                            <Text style={notice}>These charges are new. Anything you already paid for is not included below, so you won&apos;t be paying for it twice.</Text>
                        )}
                        {removed.map((charge, i) => (
                            <Text key={'removed' + i} style={notice}>{`${charge.name} (${formatMoney(charge.amount)}) has been removed.`}</Text>
                        ))}
                        {kind !== 'additional' &&
                            added.map((charge, i) => <Text key={'added' + i} style={notice}>{`${charge.name} (${formatMoney(charge.amount)}) has been added.`}</Text>)}
                        {kind === 'correction' && nothingDue && (
                            <Text style={{ ...notice, fontWeight: 'bold' }}>
                                {isClient ? 'You have no balance due for this show. No payment is needed.' : 'There is no balance due. No payment is needed.'}
                            </Text>
                        )}
                        {thanksMessage && thanksMessage.length > 0 && (
                            <>
                                <Text style={{ ...normal, fontSize: '16px', textAlign: 'left' as const }}>From {braiderName}:</Text>
                                <Section style={messageContainer}>
                                    <Text style={messageText}>"{thanksMessage}"</Text>
                                </Section>
                            </>
                        )}

                        {(horses.length > 0 || additionalCharges.length > 0) && (
                            <Section style={detailsParent}>
                                <Section style={detailsContainer}>
                                    {horses.length > 0 && (
                                        <Text style={{ ...detailRow, fontSize: '20px', fontWeight: 'bold' }}>Horse-by-Week Breakdown of Completed Services:</Text>
                                    )}
                                    {horses.map((horse) => (
                                        <Fragment key={horse.id}>
                                            <Text style={sectionTitle}>{`${horse.showName} (${horse.barnName})`}</Text>
                                            <div style={{ marginBottom: '12px', paddingLeft: '12px', marginTop: '8px' }}>
                                                <ul style={{ padding: '0', margin: '4px 0' }}>
                                                    {horse.services.map((service, i) => (
                                                        <li key={'service' + i} style={{ fontSize: '14px', color: '#444', marginBottom: '2px' }}>
                                                            {`${service.name} - ${service.days.map((day) => format(calendarDateToLocal(day), 'EEEE')).join(', ')} (${formatMoney(service.amount)})`}
                                                            <PaidTag paid={service.paid} />
                                                        </li>
                                                    ))}
                                                    {horse.expenses.map((expense, i) => (
                                                        <li key={'expense' + i} style={expenseRow}>
                                                            {`${expense.name}: ${formatMoney(expense.amount)}`}
                                                            <PaidTag paid={expense.paid} />
                                                        </li>
                                                    ))}
                                                </ul>
                                                <p
                                                    style={{ fontSize: '14px', color: '#444', margin: '8px 0 2px 0', fontWeight: 'bold' }}
                                                >{`Subtotal: ${formatMoney(horse.subtotal)}`}</p>
                                            </div>
                                        </Fragment>
                                    ))}
                                    {additionalCharges.length > 0 && (
                                        <>
                                            <Text style={sectionTitle}>Additional Charges</Text>
                                            <ul style={{ padding: '0', margin: '8px 0 12px 12px' }}>
                                                {additionalCharges.map((charge, i) => (
                                                    <li key={'charge' + i} style={expenseRow}>
                                                        {`${charge.name}: ${formatMoney(charge.amount)}`}
                                                        <PaidTag paid={charge.paid} />
                                                    </li>
                                                ))}
                                            </ul>
                                        </>
                                    )}

                                    <Hr style={hr} />
                                    {isFullInvoice && <Text style={totalRow}>{`Total: ${formatMoney(totals.total)}`}</Text>}
                                    {isFullInvoice && totals.paid > 0 && <Text style={totalRow}>{`Already Paid: ${formatMoney(totals.paid)}`}</Text>}
                                    {(!isFullInvoice || totals.paid > 0) && <Text style={totalRow}>{`Amount Due: ${formatMoney(totals.due)}`}</Text>}
                                </Section>
                            </Section>
                        )}

                        {nothingDue ? null : paymentInformation.venmo || paymentInformation.zelle ? (
                            <Section>
                                <Text style={{ ...bold, fontSize: '20px', margin: '8px 0 0 0' }}>
                                    {paymentInformation.venmo && paymentInformation.zelle ? 'Use one of the following payment methods:' : 'Use the following payment method:'}
                                </Text>
                                <Text style={{ ...italic, margin: '0 0 4px 0' }}>
                                    {isClient ? `Pay ${braiderName} or defer payment to your barn.` : `Pay ${braiderName} or defer payment to your clients.`}
                                </Text>
                                {paymentInformation.venmo && paymentInformation.venmo.trim() !== '' && (
                                    <Section style={detailsParent}>
                                        <Section
                                            style={{
                                                width: '100%',
                                                borderRadius: '8px',
                                                padding: '4px',
                                                border: '4px solid #bfdbfe',
                                                margin: '0 0 8px 0',
                                                fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
                                            }}
                                        >
                                            <Text style={{ fontWeight: 'bold', color: '#3b82f6', marginBottom: '8px', fontSize: '24px', display: 'inline-block' }}>
                                                Venmo:&nbsp;
                                            </Text>
                                            <Link href={paymentInformation.venmo} style={{ fontWeight: 'normal', color: '#3b82f6', fontSize: '24px', display: 'inline-block' }}>
                                                @{paymentInformation.venmo.substring(paymentInformation.venmo.indexOf('/u/') + 3)}
                                            </Link>
                                        </Section>
                                    </Section>
                                )}
                                {paymentInformation.zelle && paymentInformation.zelle.trim() !== '' && (
                                    <Section style={detailsParent}>
                                        <Section
                                            style={{
                                                width: '100%',
                                                borderRadius: '8px',
                                                padding: '4px',
                                                border: '4px solid #e9d5ff',
                                                margin: '0',
                                                fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
                                            }}
                                        >
                                            <Text style={{ fontWeight: 'bold', color: '#a855f7', marginBottom: '8px', fontSize: '24px', display: 'inline-block' }}>
                                                Zelle:&nbsp;
                                            </Text>
                                            <Text style={{ fontWeight: 'normal', color: '#a855f7', fontSize: '24px', display: 'inline-block' }}>
                                                {paymentInformation.zelle.indexOf('@') === -1 ? (
                                                    <span>{formatPhoneNumber(paymentInformation.zelle)}</span>
                                                ) : (
                                                    <span>
                                                        {paymentInformation.zelle.split('@')[0]}&zwnj;@{paymentInformation.zelle.split('.')[0].split('@')[1]}&zwnj;.
                                                        {paymentInformation.zelle.split('.')[1]}
                                                    </span>
                                                )}
                                            </Text>
                                        </Section>
                                    </Section>
                                )}
                            </Section>
                        ) : (
                            isClient && <Text style={italic}>No payment information provided for {braiderName}. Please contact your barn to complete payment.</Text>
                        )}

                        <Button style={button} href='https://maneaccount.com/dashboard'>
                            Go to Dashboard
                        </Button>

                        <Hr style={hr} />

                        <Text style={footer}>
                            ManeAccount does not process payments. Payments are processed through the payment processor of your choice.{' '}
                            {isClient
                                ? `You received this email because a barn connected you to their account, and a braider completed services for one or more of your horses.`
                                : `You received this email because you enabled
                            notifications for job completions. You can disable these notifications in your dashboard settings.`}
                            <br />
                            <Link href='https://maneaccount.com' style={linkStyle}>
                                maneaccount.com
                            </Link>
                        </Text>
                    </Section>
                </Container>
            </Body>
        </Html>
    );
};

export default ManeAccountInvoiceEmail;

const main = {
    backgroundColor: '#ffffff',
    fontFamily: 'Helvetica, HelveticaNeue, Arial, sans-serif',
};

const container = {
    backgroundColor: '#ffffff',
    maxWidth: '550px',
};

const header = {
    marginBottom: '16px',
    width: '100%',
    textAlign: 'center' as const,
    padding: '45px',
    backgroundColor: '#538475',
    border: '2px solid #3f6559',
    borderRadius: '14px',
};

const detailsParent = {
    margin: '0 auto',
    padding: '0',
};

const detailsContainer = {
    backgroundColor: '#eef5f1',
    border: '1px solid #69a190',
    padding: '16px',
    borderRadius: '8px',
    textAlign: 'left' as const,
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    margin: '0 0 10px 0',
};

const notice = {
    color: '#444',
    fontSize: '16px',
    lineHeight: '24px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    margin: '10px 0',
};

const imageStyle = {
    maxWidth: '460px',
};

const content = {
    padding: '0 15px',
    textAlign: 'center' as const,
    border: '2px solid #3f6559',
    borderRadius: '14px',
};

const h1 = {
    color: '#1c1917',
    fontSize: '32px',
    fontWeight: 'bold',
    textAlign: 'center' as const,
    margin: '20px 0 10px 0',
    fontFamily: 'Lusitana, EB Garamond, Georgia, serif',
};

const textBlock = {
    textAlign: 'center' as const,
    margin: '10px 0',
};

const bold = {
    color: '#444',
    fontSize: '18px',
    lineHeight: '26px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    display: 'inline-block',
    fontWeight: 'bold',
    margin: '0',
};

const normal = {
    color: '#444',
    fontSize: '18px',
    lineHeight: '26px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    display: 'inline-block',
    fontWeight: 'normal',
    margin: '0',
};

const italic = {
    color: '#8f8d8d',
    fontSize: '16px',
    lineHeight: '24px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    display: 'inline-block',
    fontWeight: 'normal',
    margin: '4px 0',
    fontStyle: 'italic',
};

const messageContainer = {
    backgroundColor: '#f9fafb',
    padding: '16px',
    borderRadius: '8px',
    margin: '10px auto 20px auto',
    textAlign: 'left' as const,
    borderLeft: '4px solid #538475',
};

const messageText = {
    color: '#444',
    fontSize: '16px',
    lineHeight: '24px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    fontStyle: 'italic',
};

const detailRow = {
    color: '#444',
    fontSize: '16px',
    lineHeight: '24px',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    margin: '4px 0',
};

const sectionTitle = {
    ...detailRow,
    fontWeight: 'bold',
    marginTop: '12px',
    borderBottom: '1px solid #ccc',
    paddingBottom: '4px',
};

const expenseRow = { color: '#d97706', fontWeight: 'bold', fontSize: '14px', marginBottom: '2px' };

const totalRow = { ...detailRow, fontSize: '18px', fontWeight: 'bold', textAlign: 'left' as const };

const profileImage = {
    width: '125px',
    height: '125px',
    borderRadius: '50%',
    objectFit: 'cover' as const,
    marginBottom: '16px',
    marginTop: '16px',
    textAlign: 'center' as const,
    margin: '0 auto',
    border: '2px solid #3f6559',
};

const label = {
    fontWeight: 'bold',
    marginRight: '8px',
};

const button = {
    backgroundColor: '#538475',
    color: '#ffffff',
    fontSize: '16px',
    fontWeight: 'bold',
    textAlign: 'center' as const,
    padding: '12px 24px',
    borderRadius: '8px',
    textDecoration: 'none',
    display: 'inline-block',
    fontFamily: 'Figtree, Helvetica, HelveticaNeue, Verdana, sans-serif',
    margin: '20px 0 0 0',
};

const hr = {
    borderColor: '#e6e6e6',
    margin: '20px 0',
};

const footer = {
    color: '#8898aa',
    fontSize: '12px',
    lineHeight: '16px',
    textAlign: 'center' as const,
    fontFamily: 'Figtree, Helvetica, Verdana, sans-serif',
};

const linkStyle = {
    color: '#538475',
    textDecoration: 'underline',
    fontFamily: 'Figtree, Helvetica, Verdana, sans-serif',
};
