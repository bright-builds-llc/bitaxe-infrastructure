// Synthetic inventory shared by the offline preflight and CLI tests.
export function sample() {
    const subnet = { VpcId: "private-Network", SubnetId: "private-Subnet" };
    const GroupId = "private-Firewall";
    const host = "private-Host";
    const profile = "private-profile-arn";
    const disk = "private-disk";
    return {
        stack: {
            StackName: "bitaxe-staging-mainnet",
            StackStatus: "CREATE_COMPLETE",
            Tags: [{ Key: "Project", Value: "bitaxe-staging" }],
            Parameters: [
                { ParameterKey: "Chain", ParameterValue: "mainnet" },
                { ParameterKey: "OperatorCIDR", ParameterValue: "disabled" },
            ],
            Outputs: [{ OutputKey: "HostId", OutputValue: host }],
        },
        resources: ["Network", "Subnet", "Host", "Firewall", "Profile", "Role"].map((name) => ({
            LogicalResourceId: name,
            PhysicalResourceId: "private-" + name,
            ResourceStatus: "CREATE_COMPLETE",
        })),
        instance: {
            ...subnet,
            InstanceId: host,
            InstanceType: "m7i.large",
            State: { Name: "stopped" },
            Tags: [
                { Key: "Project", Value: "bitaxe-staging" },
                { Key: "BitcoinNetwork", Value: "mainnet" },
            ],
            MetadataOptions: { HttpTokens: "required", HttpPutResponseHopLimit: 1 },
            IamInstanceProfile: { Arn: profile },
            NetworkInterfaces: [{ ...subnet, Groups: [{ GroupId }] }],
            SecurityGroups: [{ GroupId }],
            RootDeviceName: "/dev/sda1",
            BlockDeviceMappings: [
                { DeviceName: "/dev/sda1", Ebs: { VolumeId: disk, DeleteOnTermination: true } },
            ],
        },
        firewall: { GroupId, VpcId: subnet.VpcId, IpPermissions: [] },
        disk: {
            VolumeId: disk,
            Encrypted: true,
            VolumeType: "gp3",
            Size: 200,
            State: "in-use",
            Attachments: [
                {
                    InstanceId: host,
                    State: "attached",
                    Device: "/dev/sda1",
                    DeleteOnTermination: true,
                },
            ],
        },
        profile: {
            InstanceProfileName: "private-Profile",
            Arn: profile,
            Roles: [{ RoleName: "private-Role" }],
        },
        zones: [{ Name: "bitaxe.brightbuildsllc.us.", Config: { PrivateZone: false } }],
        records: [{ Name: "bitaxe.brightbuildsllc.us.", Type: "SOA" }],
    };
}
